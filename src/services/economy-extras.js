import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import { pool } from "../database/database.js";

const DEFAULT_ROBBERY_SETTINGS = { success_chance_percent: 50, cooldown_minutes: 60, max_amount: 5000, fine_percent: 25 };

async function getRobberySettings(guildId) {
  const result = await pool.query("SELECT settings->'robbery' AS robbery FROM economy_settings WHERE guild_id=$1", [guildId]);
  return { ...DEFAULT_ROBBERY_SETTINGS, ...(result.rows[0]?.robbery || {}) };
}

export const economyExtraCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("ranking")
    .setDescription("Muestra el ranking de las mayores fortunas del servidor.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("rob")
    .setDescription("Intenta robar monedas a otro miembro.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro al que quieres intentar robar.").setRequired(true))
    .addIntegerOption(option => option.setName("cantidad").setDescription("Cantidad que intentas robar.").setMinValue(1).setMaxValue(1000000000).setRequired(true))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("add")
    .setDescription("Gestiona recompensas de economía.")
    .addSubcommand(subcommand => subcommand
      .setName("money")
      .setDescription("Añade monedas al monedero de un miembro.")
      .addUserOption(option => option.setName("usuario").setDescription("Miembro que recibirá las monedas.").setRequired(true))
      .addIntegerOption(option => option.setName("cantidad").setDescription("Cantidad de monedas que se entregará.").setMinValue(1).setMaxValue(1000000000).setRequired(true))
      .addStringOption(option => option.setName("motivo").setDescription("Motivo de la recompensa.").setMaxLength(200).setRequired(true)))
    .toJSON()
];

async function handleEconomyRanking(interaction) {
  const result = await pool.query(
    `SELECT user_id, balance,
            ROW_NUMBER() OVER (ORDER BY balance DESC, updated_at ASC, user_id ASC) AS position
     FROM economy_wallets
     WHERE guild_id=$1 AND balance > 0
     ORDER BY balance DESC, updated_at ASC, user_id ASC
     LIMIT 10`,
    [interaction.guildId]
  );
  if (!result.rowCount) {
    await interaction.reply({ content: "Todavía no hay miembros con monedas para mostrar en el ranking.", ephemeral: true });
    return;
  }
  const lines = result.rows.map((row, index) =>
    (index + 1) + ". <@" + row.user_id + "> — **" + Number(row.balance).toLocaleString("es-ES") + " 🪙**"
  );
  const ownPosition = await pool.query(
    `SELECT position, balance FROM (
       SELECT user_id, balance,
              ROW_NUMBER() OVER (ORDER BY balance DESC, updated_at ASC, user_id ASC) AS position
       FROM economy_wallets WHERE guild_id=$1 AND balance > 0
     ) ranked WHERE user_id=$2`,
    [interaction.guildId, interaction.user.id]
  );
  let footer = "";
  if (ownPosition.rowCount) {
    footer = "\\n\\nTu posición: **#" + ownPosition.rows[0].position +
      "** · Saldo: **" + Number(ownPosition.rows[0].balance).toLocaleString("es-ES") + " 🪙**";
  }
  await interaction.reply({
    content: "**🏆 Ranking de economía · Top 10**\\n\\n" + lines.join("\\n") + footer,
    allowedMentions: { parse: [] }
  });
}

async function handleRob(interaction) {
  const target = interaction.options.getUser("usuario", true);
  const amount = interaction.options.getInteger("cantidad", true);
  if (target.bot || target.id === interaction.user.id) {
    await interaction.reply({ content: "No puedes robar a bots ni a ti mismo.", ephemeral: true });
    return;
  }

  const robberySettings = await getRobberySettings(interaction.guildId);
  if (amount > robberySettings.max_amount) {
    await interaction.reply({ content: "El límite máximo de robo de este servidor es **" + Number(robberySettings.max_amount).toLocaleString("es-ES") + " 🪙**.", ephemeral: true });
    return;
  }
  const client = await pool.connect();
  let outcome;
  try {
    await client.query("BEGIN");
    const userIds = [interaction.user.id, target.id].sort();
    for (const userId of userIds) {
      await client.query(
        `INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2)
         ON CONFLICT (guild_id,user_id) DO NOTHING`,
        [interaction.guildId, userId]
      );
    }
    const wallets = await client.query(
      `SELECT user_id,balance FROM economy_wallets
       WHERE guild_id=$1 AND user_id=ANY($2::varchar[])
       ORDER BY user_id FOR UPDATE`,
      [interaction.guildId, userIds]
    );
    const walletByUser = new Map(wallets.rows.map(row => [row.user_id, Number(row.balance)]));
    const thiefBalance = walletByUser.get(interaction.user.id) ?? 0;
    const victimBalance = walletByUser.get(target.id) ?? 0;
    if (victimBalance < amount) {
      await client.query("ROLLBACK");
      await interaction.reply({
        content: "Ese miembro no tiene suficientes monedas. Su saldo actual es **" + victimBalance.toLocaleString("es-ES") + " 🪙**.",
        ephemeral: true
      });
      return;
    }
    const previous = await client.query(
      `SELECT claimed_at FROM economy_claims
       WHERE guild_id=$1 AND user_id=$2 AND claim_type='rob'
       ORDER BY claimed_at DESC LIMIT 1`,
      [interaction.guildId, interaction.user.id]
    );
    const lastAttempt = previous.rows[0]?.claimed_at ? new Date(previous.rows[0].claimed_at) : null;
    const nextAttempt = lastAttempt ? new Date(lastAttempt.getTime() + Number(robberySettings.cooldown_minutes) * 60 * 1000) : null;
    if (nextAttempt && nextAttempt > new Date()) {
      await client.query("ROLLBACK");
      await interaction.reply({
        content: "Ya has intentado robar recientemente. Podrás volver a intentarlo <t:" + Math.floor(nextAttempt.getTime() / 1000) + ":R>.",
        ephemeral: true
      });
      return;
    }

    const success = Math.random() < Number(robberySettings.success_chance_percent) / 100;
    const claimKey = "rob:" + interaction.id;
    await client.query(
      `INSERT INTO economy_claims (guild_id,user_id,claim_type,claim_key,reward_amount)
       VALUES ($1,$2,'rob',$3,0)`,
      [interaction.guildId, interaction.user.id, claimKey]
    );

    if (success) {
      const thiefAfter = thiefBalance + amount;
      const victimAfter = victimBalance - amount;
      if (!Number.isSafeInteger(thiefAfter)) throw new Error("El saldo supera el límite admitido.");
      await client.query(
        `UPDATE economy_wallets SET balance=$3,lifetime_earned=lifetime_earned+$4,updated_at=NOW()
         WHERE guild_id=$1 AND user_id=$2`,
        [interaction.guildId, interaction.user.id, thiefAfter, amount]
      );
      await client.query(
        `UPDATE economy_wallets SET balance=$3,lifetime_spent=lifetime_spent+$4,updated_at=NOW()
         WHERE guild_id=$1 AND user_id=$2`,
        [interaction.guildId, target.id, victimAfter, amount]
      );
      await client.query(
        `INSERT INTO economy_transactions
         (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
         VALUES ($1,$2,$3,$4,'rob_gain',$5,$6::jsonb),($1,$7,$8,$9,'rob_loss',$10,$6::jsonb)`,
        [interaction.guildId, interaction.user.id, amount, thiefAfter, "rob:" + interaction.id + ":gain",
         JSON.stringify({ targetId: target.id }), target.id, -amount, victimAfter, "rob:" + interaction.id + ":loss"]
      );
      outcome = { success: true, amount, balance: thiefAfter };
    } else {
      const fine = Math.min(thiefBalance, Math.max(1, Math.floor(amount * Number(robberySettings.fine_percent) / 100)));
      const thiefAfter = thiefBalance - fine;
      if (fine > 0) {
        await client.query(
          `UPDATE economy_wallets SET balance=$3,lifetime_spent=lifetime_spent+$4,updated_at=NOW()
           WHERE guild_id=$1 AND user_id=$2`,
          [interaction.guildId, interaction.user.id, thiefAfter, fine]
        );
        await client.query(
          `INSERT INTO economy_transactions
           (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
           VALUES ($1,$2,$3,$4,'rob_fine',$5,$6::jsonb)`,
          [interaction.guildId, interaction.user.id, -fine, thiefAfter, "rob:" + interaction.id + ":fine",
           JSON.stringify({ targetId: target.id, requestedAmount: amount })]
        );
      }
      outcome = { success: false, fine, balance: thiefAfter };
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  if (outcome.success) {
    await interaction.reply({
      content: "🎭 ¡El robo ha salido bien! Has conseguido **" + outcome.amount.toLocaleString("es-ES") +
        " 🪙** de " + target.toString() + ". Tu saldo ahora es **" +
        outcome.balance.toLocaleString("es-ES") + " 🪙**.",
      allowedMentions: { users: [target.id] }
    });
  } else {
    await interaction.reply({
      content: "🚨 ¡Te han descubierto! Has pagado una multa de **" +
        outcome.fine.toLocaleString("es-ES") + " 🪙**. Tu saldo ahora es **" +
        outcome.balance.toLocaleString("es-ES") + " 🪙**.",
      ephemeral: false
    });
  }
}

async function handleAddMoney(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) &&
      !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: "Necesitas permisos de Administrador o Gestionar servidor para entregar monedas.", ephemeral: true });
    return;
  }
  const target = interaction.options.getUser("usuario", true);
  const amount = interaction.options.getInteger("cantidad", true);
  const reason = interaction.options.getString("motivo", true).trim();
  if (target.bot) {
    await interaction.reply({ content: "No se pueden entregar recompensas a cuentas de bot.", ephemeral: true });
    return;
  }
  if (!reason) {
    await interaction.reply({ content: "Debes indicar el motivo de la entrega.", ephemeral: true });
    return;
  }
  const client = await pool.connect();
  let balance;
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2)
       ON CONFLICT (guild_id,user_id) DO NOTHING`,
      [interaction.guildId, target.id]
    );
    const wallet = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
      [interaction.guildId, target.id]
    );
    const current = Number(wallet.rows[0].balance);
    balance = current + amount;
    if (!Number.isSafeInteger(balance)) throw new Error("El saldo supera el límite admitido.");
    await client.query(
      `UPDATE economy_wallets SET balance=$3,lifetime_earned=lifetime_earned+$4,updated_at=NOW()
       WHERE guild_id=$1 AND user_id=$2`,
      [interaction.guildId, target.id, balance, amount]
    );
    await client.query(
      `INSERT INTO economy_transactions
       (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
       VALUES ($1,$2,$3,$4,'admin_add',$5,$6::jsonb)`,
      [interaction.guildId, target.id, amount, balance, "admin-add:" + interaction.id,
       JSON.stringify({ moderatorId: interaction.user.id, reason })]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await interaction.reply({
    content: "✅ " + interaction.user.toString() + " ha entregado **" + amount.toLocaleString("es-ES") +
      " 🪙** a " + target.toString() + ".\\nMotivo: " + reason +
      "\\nNuevo saldo: **" + balance.toLocaleString("es-ES") + " 🪙**.",
    allowedMentions: { users: [target.id] }
  });
}

export async function handleEconomyExtraInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  try {
    if (interaction.commandName === "ranking") await handleEconomyRanking(interaction);
    else if (interaction.commandName === "rob") await handleRob(interaction);
    else if (interaction.commandName === "add" && interaction.options.getSubcommand() === "money") {
      await handleAddMoney(interaction);
    } else return;
  } catch (error) {
    console.error("[ECONOMÍA] Error en función adicional:", error);
    const message = "No se pudo completar la operación. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
    } else {
      await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
    }
  }
}

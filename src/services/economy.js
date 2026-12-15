import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getEconomyWallet, transferEconomyCoins } from "../database/economy.js";

const DAILY_REWARD = 100;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const economyCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("balance")
    .setDescription("Consulta tu saldo de monedas o el de otro miembro.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro que quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("daily")
    .setDescription("Recoge tu recompensa diaria de monedas.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("pay")
    .setDescription("Transfiere monedas a otro miembro del servidor.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro que recibirá las monedas.").setRequired(true))
    .addIntegerOption(option => option.setName("cantidad").setDescription("Cantidad de monedas que quieres enviar.").setMinValue(1).setRequired(true))
    .toJSON()
];

async function handleBalance(interaction) {
  const target = interaction.options.getUser("usuario") ?? interaction.user;
  const wallet = await getEconomyWallet(interaction.guildId, target.id);
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: "Monedero de " + target.username, iconURL: target.displayAvatarURL() })
    .setDescription("**" + wallet.balance.toLocaleString("es-ES") + " 🪙**")
    .addFields(
      { name: "Total ganado", value: wallet.lifetime_earned.toLocaleString("es-ES") + " 🪙", inline: true },
      { name: "Total gastado", value: wallet.lifetime_spent.toLocaleString("es-ES") + " 🪙", inline: true }
    );
  await interaction.reply({ embeds: [embed], ephemeral: target.id !== interaction.user.id });
}

async function claimDaily(guildId, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO economy_wallets (guild_id, user_id)
       VALUES ($1, $2) ON CONFLICT (guild_id, user_id) DO NOTHING`,
      [guildId, userId]
    );
    await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id = $1 AND user_id = $2 FOR UPDATE",
      [guildId, userId]
    );
    const previous = await client.query(
      `SELECT claimed_at FROM economy_claims
       WHERE guild_id = $1 AND user_id = $2 AND claim_type = 'daily'
       ORDER BY claimed_at DESC LIMIT 1`,
      [guildId, userId]
    );
    const now = new Date();
    const lastClaim = previous.rows[0]?.claimed_at ? new Date(previous.rows[0].claimed_at) : null;
    const nextClaimAt = lastClaim ? new Date(lastClaim.getTime() + DAILY_COOLDOWN_MS) : null;
    if (nextClaimAt && nextClaimAt > now) {
      await client.query("ROLLBACK");
      return { success: false, nextClaimAt };
    }

    const walletResult = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id = $1 AND user_id = $2",
      [guildId, userId]
    );
    const balance = Number(walletResult.rows[0].balance) + DAILY_REWARD;
    const claimKey = "daily:" + now.toISOString();
    const transaction = await client.query(
      `INSERT INTO economy_transactions
       (guild_id, user_id, amount, balance_after, transaction_type, idempotency_key, metadata)
       VALUES ($1, $2, $3, $4, 'daily_reward', $5, $6::jsonb)
       RETURNING id`,
      [guildId, userId, DAILY_REWARD, balance, claimKey, JSON.stringify({ source: "daily_command" })]
    );
    await client.query(
      `INSERT INTO economy_claims (guild_id, user_id, claim_type, claim_key, reward_amount)
       VALUES ($1, $2, 'daily', $3, $4)`,
      [guildId, userId, claimKey, DAILY_REWARD]
    );
    await client.query(
      `UPDATE economy_wallets
       SET balance = $3, lifetime_earned = lifetime_earned + $4, updated_at = NOW()
       WHERE guild_id = $1 AND user_id = $2`,
      [guildId, userId, balance, DAILY_REWARD]
    );
    await client.query("COMMIT");
    return { success: true, balance, transactionId: Number(transaction.rows[0].id) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function handlePay(interaction) {
  const recipient = interaction.options.getUser("usuario", true);
  const amount = interaction.options.getInteger("cantidad", true);
  if (recipient.bot) {
    await interaction.reply({ content: "No puedes transferir monedas a un bot.", ephemeral: true });
    return;
  }
  if (recipient.id === interaction.user.id) {
    await interaction.reply({ content: "No puedes transferirte monedas a ti mismo.", ephemeral: true });
    return;
  }
  const result = await transferEconomyCoins({
    guildId: interaction.guildId,
    fromUserId: interaction.user.id,
    toUserId: recipient.id,
    amount,
    idempotencyKey: "pay:" + interaction.id
  });
  if (!result.success) {
    const message = result.reason === "insufficient_funds"
      ? "No tienes suficientes monedas. Tu saldo actual es **" + result.balance.toLocaleString("es-ES") + " 🪙**."
      : "La cantidad no es válida para esta transferencia.";
    await interaction.reply({ content: message, ephemeral: true });
    return;
  }
  await interaction.reply({
    content: " has transferido **" + amount.toLocaleString("es-ES") + " 🪙** a " + recipient.toString() +
      ". Tu nuevo saldo es **" + result.senderBalance.toLocaleString("es-ES") + " 🪙**.",
    allowedMentions: { users: [recipient.id] }
  });
}

async function handleDaily(interaction) {
  const result = await claimDaily(interaction.guildId, interaction.user.id);
  if (!result.success) {
    const timestamp = Math.floor(result.nextClaimAt.getTime() / 1000);
    await interaction.reply({
      content: "Ya has recogido tu recompensa diaria. Podrás volver a reclamarla <t:" + timestamp + ":R>.",
      ephemeral: true
    });
    return;
  }
  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle("¡Recompensa diaria recogida!")
    .setDescription("Has recibido **" + DAILY_REWARD.toLocaleString("es-ES") + " 🪙**.\nTu saldo ahora es **" + result.balance.toLocaleString("es-ES") + " 🪙**.")
    .setFooter({ text: "Puedes volver a recogerla dentro de 24 horas." });
  await interaction.reply({ embeds: [embed], ephemeral: false });
}

export async function handleEconomyInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (!["balance", "daily", "pay"].includes(interaction.commandName)) return;
  try {
    if (interaction.commandName === "balance") await handleBalance(interaction);
    else if (interaction.commandName === "daily") await handleDaily(interaction);
    else await handlePay(interaction);
  } catch (error) {
    console.error("[ECONOMÍA] Error procesando comando:", error);
    const message = "No se pudo completar la operación de Economía. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
    } else {
      await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
    }
  }
}

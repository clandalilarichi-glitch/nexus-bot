import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getEconomyWallet, transferEconomyCoins } from "../database/economy.js";

const DAILY_REWARD = 100;
const WEEKLY_MISSIONS = [
  { key: "messages_100", title: "Conversador", description: "Envía 100 mensajes en el servidor.", type: "messages", target: 100, reward: 250 },
  { key: "messages_300", title: "Muy activo", description: "Envía 300 mensajes en el servidor.", type: "messages", target: 300, reward: 600 },
  { key: "daily_3", title: "Constancia diaria", description: "Recoge tu recompensa diaria 3 veces.", type: "daily", target: 3, reward: 400 },
  { key: "work_5", title: "A trabajar", description: "Completa 5 jornadas de trabajo.", type: "work", target: 5, reward: 350 },
  { key: "invite_1", title: "Una nueva cara", description: "Consigue 1 invitación válida.", type: "invites", target: 1, reward: 500 },
  { key: "shop_2", title: "Cliente habitual", description: "Compra 2 artículos en la tienda.", type: "shop_purchase", target: 2, reward: 300 },
  { key: "giveaway_1", title: "Participa", description: "Participa en 1 sorteo o evento.", type: "community", target: 1, reward: 250 }
];

function getMadridWeekKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const localDate = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  const day = (localDate.getUTCDay() + 6) % 7;
  localDate.setUTCDate(localDate.getUTCDate() - day);
  return localDate.toISOString().slice(0, 10);
}

async function ensureWeeklyMissions(guildId, weekKey) {
  await pool.query(
    `INSERT INTO economy_weekly_missions
     (guild_id, week_key, mission_key, title, description, mission_type, target, reward)
     SELECT $1, $2, mission_key, title, description, mission_type, target, reward
     FROM (VALUES
       ('messages_100','Conversador','Envía 100 mensajes en el servidor.','messages',100,250),
       ('messages_300','Muy activo','Envía 300 mensajes en el servidor.','messages',300,600),
       ('daily_3','Constancia diaria','Recoge tu recompensa diaria 3 veces.','daily',3,400),
       ('work_5','A trabajar','Completa 5 jornadas de trabajo.','work',5,350),
       ('invite_1','Una nueva cara','Consigue 1 invitación válida.','invites',1,500),
       ('shop_2','Cliente habitual','Compra 2 artículos en la tienda.','shop_purchase',2,300),
       ('giveaway_1','Participa','Participa en 1 sorteo o evento.','community',1,250)
     ) AS mission(mission_key,title,description,mission_type,target,reward)
     ON CONFLICT (guild_id, week_key, mission_key) DO NOTHING`,
    [guildId, weekKey]
  );
}

export async function recordWeeklyMissionProgress({ guildId, userId, type, amount = 1 }) {
  if (!guildId || !userId || !Number.isSafeInteger(amount) || amount <= 0) return;
  const weekKey = getMadridWeekKey();
  await ensureWeeklyMissions(guildId, weekKey);
  await pool.query(
    `INSERT INTO economy_mission_progress
     (guild_id, user_id, week_key, mission_key, progress)
     SELECT $1, $2, $3, mission_key, LEAST($4, target)
     FROM economy_weekly_missions
     WHERE guild_id = $1 AND week_key = $3 AND mission_type = $5
     ON CONFLICT (guild_id, user_id, week_key, mission_key)
     DO UPDATE SET
       progress = LEAST(
         (SELECT target FROM economy_weekly_missions
          WHERE guild_id=EXCLUDED.guild_id AND week_key=EXCLUDED.week_key
            AND mission_key=EXCLUDED.mission_key),
         economy_mission_progress.progress + EXCLUDED.progress),
       completed_at = CASE
         WHEN economy_mission_progress.progress + EXCLUDED.progress >=
           (SELECT target FROM economy_weekly_missions
            WHERE guild_id=EXCLUDED.guild_id AND week_key=EXCLUDED.week_key
              AND mission_key=EXCLUDED.mission_key)
         THEN COALESCE(economy_mission_progress.completed_at, NOW())
         ELSE economy_mission_progress.completed_at END,
       updated_at = NOW()`,
    [guildId, userId, weekKey, amount, type]
  );
}

async function handleMissions(interaction) {
  const weekKey = getMadridWeekKey();
  await ensureWeeklyMissions(interaction.guildId, weekKey);
  const result = await pool.query(
    `SELECT m.mission_key, m.title, m.description, m.target, m.reward,
            COALESCE(p.progress, 0) AS progress, p.completed_at, p.claimed_at
     FROM economy_weekly_missions m
     LEFT JOIN economy_mission_progress p
       ON p.guild_id = m.guild_id AND p.week_key = m.week_key
       AND p.mission_key = m.mission_key AND p.user_id = $3
     WHERE m.guild_id = $1 AND m.week_key = $2
     ORDER BY m.mission_key`,
    [interaction.guildId, weekKey, interaction.user.id]
  );
  const lines = result.rows.map(mission => {
    const progress = Number(mission.progress);
    const status = mission.claimed_at ? "✅ Reclamada" :
      progress >= Number(mission.target) ? "✅ Completada · usa /missionclaim" : "🔄 En progreso";
    return "**" + mission.title + "** — " + mission.description +
      "\\nProgreso: **" + progress + "/" + mission.target + "** · Premio: **" +
      Number(mission.reward).toLocaleString("es-ES") + " 🪙**\\n" + status;
  });
  await interaction.reply({
    content: "**Misiones semanales**\\nSemana desde el lunes: " + weekKey +
      "\\n\\n" + lines.join("\\n\\n"),
    ephemeral: true
  });
}

async function handleMissionClaim(interaction) {
  const missionKey = interaction.options.getString("mision", true);
  const weekKey = getMadridWeekKey();
  await ensureWeeklyMissions(interaction.guildId, weekKey);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const missionResult = await client.query(
      `SELECT m.title, m.target, m.reward, p.progress, p.claimed_at
       FROM economy_weekly_missions m
       LEFT JOIN economy_mission_progress p
         ON p.guild_id = m.guild_id AND p.week_key = m.week_key
         AND p.mission_key = m.mission_key AND p.user_id = $3
       WHERE m.guild_id = $1 AND m.week_key = $2 AND m.mission_key = $4
       FOR UPDATE OF m`,
      [interaction.guildId, weekKey, interaction.user.id, missionKey]
    );
    const mission = missionResult.rows[0];
    if (!mission) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "No existe esa misión esta semana. Consulta /missions.", ephemeral: true });
      return;
    }
    if (!mission.progress || Number(mission.progress) < Number(mission.target)) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "Todavía no has completado esta misión.", ephemeral: true });
      return;
    }
    if (mission.claimed_at) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "Ya has reclamado esta recompensa.", ephemeral: true });
      return;
    }
    await client.query(
      `INSERT INTO economy_wallets (guild_id, user_id) VALUES ($1,$2)
       ON CONFLICT (guild_id,user_id) DO NOTHING`,
      [interaction.guildId, interaction.user.id]
    );
    const wallet = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
      [interaction.guildId, interaction.user.id]
    );
    const reward = Number(mission.reward);
    const balance = Number(wallet.rows[0].balance) + reward;
    if (!Number.isSafeInteger(balance)) throw new Error("El saldo supera el límite admitido.");
    const idempotencyKey = "mission:" + weekKey + ":" + missionKey;
    await client.query(
      `INSERT INTO economy_transactions
       (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
       VALUES ($1,$2,$3,$4,'mission_reward',$5,$6::jsonb)`,
      [interaction.guildId, interaction.user.id, reward, balance, idempotencyKey,
       JSON.stringify({ missionKey, weekKey })]
    );
    await client.query(
      `UPDATE economy_wallets SET balance=$3, lifetime_earned=lifetime_earned+$4, updated_at=NOW()
       WHERE guild_id=$1 AND user_id=$2`,
      [interaction.guildId, interaction.user.id, balance, reward]
    );
    await client.query(
      `UPDATE economy_mission_progress SET claimed_at=NOW(), updated_at=NOW()
       WHERE guild_id=$1 AND user_id=$2 AND week_key=$3 AND mission_key=$4`,
      [interaction.guildId, interaction.user.id, weekKey, missionKey]
    );
    await client.query("COMMIT");
    await interaction.reply({
      content: "¡Has reclamado **" + reward.toLocaleString("es-ES") +
        " 🪙** por la misión **" + mission.title + "**! Tu saldo es **" +
        balance.toLocaleString("es-ES") + " 🪙**.",
      ephemeral: true
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


async function handleShop(interaction) {
  const result = await pool.query(
    `SELECT item_key, name, description, category, price, stock
     FROM economy_shop_items
     WHERE guild_id=$1 AND active=TRUE AND (weekly_only=FALSE OR stock IS NULL OR stock > 0)
     ORDER BY category, price, name`,
    [interaction.guildId]
  );
  if (!result.rowCount) {
    await interaction.reply({
      content: "La tienda todavía no tiene artículos disponibles. El administrador podrá añadir roles, objetos, experiencia, personalización, packs y artículos semanales desde NEXUS CONTROL.",
      ephemeral: true
    });
    return;
  }
  const lines = result.rows.map(item =>
    "`" + item.item_key + "` · **" + item.name + "** — " +
    Number(item.price).toLocaleString("es-ES") + " 🪙" +
    (item.stock === null ? "" : " · Existencias: " + item.stock) +
    (item.description ? "\\n" + item.description : "")
  );
  await interaction.reply({
    content: "**Tienda de la comunidad**\\nCompra con `/buy articulo cantidad`.\\n\\n" + lines.join("\\n\\n"),
    ephemeral: true
  });
}

async function handleBuy(interaction) {
  const itemKey = interaction.options.getString("articulo", true);
  const quantity = interaction.options.getInteger("cantidad") ?? 1;
  const client = await pool.connect();
  let purchase;
  try {
    await client.query("BEGIN");
    const itemResult = await client.query(
      `SELECT item_key, name, description, category, price, stock, weekly_only, metadata
       FROM economy_shop_items
       WHERE guild_id=$1 AND item_key=$2 AND active=TRUE
       FOR UPDATE`,
      [interaction.guildId, itemKey]
    );
    const item = itemResult.rows[0];
    if (!item) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "No encuentro ese artículo. Consulta /shop para ver los disponibles.", ephemeral: true });
      return;
    }
    if (item.stock !== null && Number(item.stock) < quantity) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "No quedan suficientes unidades de ese artículo.", ephemeral: true });
      return;
    }
    const total = Number(item.price) * quantity;
    if (!Number.isSafeInteger(total) || total <= 0) throw new Error("Importe de compra no válido.");
    await client.query(
      `INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2)
       ON CONFLICT (guild_id,user_id) DO NOTHING`,
      [interaction.guildId, interaction.user.id]
    );
    const walletResult = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
      [interaction.guildId, interaction.user.id]
    );
    const balanceBefore = Number(walletResult.rows[0].balance);
    if (balanceBefore < total) {
      await client.query("ROLLBACK");
      await interaction.reply({
        content: "No tienes suficientes monedas. Necesitas **" + total.toLocaleString("es-ES") +
          " 🪙** y tienes **" + balanceBefore.toLocaleString("es-ES") + " 🪙**.",
        ephemeral: true
      });
      return;
    }
    const balanceAfter = balanceBefore - total;
    if (item.stock !== null) {
      await client.query(
        "UPDATE economy_shop_items SET stock=stock-$3, updated_at=NOW() WHERE guild_id=$1 AND item_key=$2",
        [interaction.guildId, itemKey, quantity]
      );
    }
    await client.query(
      `INSERT INTO economy_inventory (guild_id,user_id,item_key,quantity,metadata)
       VALUES ($1,$2,$3,$4,$5::jsonb)
       ON CONFLICT (guild_id,user_id,item_key)
       DO UPDATE SET quantity=economy_inventory.quantity+EXCLUDED.quantity`,
      [interaction.guildId, interaction.user.id, itemKey, quantity,
       JSON.stringify({ name: item.name, category: item.category, itemMetadata: item.metadata })]
    );
    await client.query(
      `INSERT INTO economy_transactions
       (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
       VALUES ($1,$2,$3,$4,'shop_purchase',$5,$6::jsonb)`,
      [interaction.guildId, interaction.user.id, -total, balanceAfter, "shop:" + interaction.id,
       JSON.stringify({ itemKey, quantity, unitPrice: Number(item.price) })]
    );
    await client.query(
      `UPDATE economy_wallets SET balance=$3, lifetime_spent=lifetime_spent+$4, updated_at=NOW()
       WHERE guild_id=$1 AND user_id=$2`,
      [interaction.guildId, interaction.user.id, balanceAfter, total]
    );
    await client.query("COMMIT");
    purchase = { name: item.name, quantity, total, balanceAfter };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await recordWeeklyMissionProgress({
    guildId: interaction.guildId, userId: interaction.user.id, type: "shop_purchase"
  });
  await interaction.reply({
    content: "¡Compra realizada! Has adquirido **" + purchase.quantity + " × " + purchase.name +
      "** por **" + purchase.total.toLocaleString("es-ES") + " 🪙**.\\nTu saldo: **" +
      purchase.balanceAfter.toLocaleString("es-ES") + " 🪙**. Consulta `/inventory`.",
    ephemeral: true
  });
}

async function handleInventory(interaction) {
  const result = await pool.query(
    `SELECT item_key, quantity, metadata, acquired_at
     FROM economy_inventory
     WHERE guild_id=$1 AND user_id=$2 AND quantity > 0
     ORDER BY acquired_at DESC`,
    [interaction.guildId, interaction.user.id]
  );
  if (!result.rowCount) {
    await interaction.reply({ content: "Tu inventario está vacío. Puedes conseguir artículos en `/shop`.", ephemeral: true });
    return;
  }
  const lines = result.rows.map(item => {
    const name = item.metadata?.name || item.item_key;
    return "• **" + name + "** × " + item.quantity + " · `" + item.item_key + "`";
  });
  await interaction.reply({ content: "**Tu inventario**\\n" + lines.join("\\n"), ephemeral: true });
}


const ACTIVITY_CONFIG = {
  work: { cooldownMs: 60 * 60 * 1000, minReward: 80, maxReward: 140, successChance: 1 },
  crime: { cooldownMs: 2 * 60 * 60 * 1000, minReward: 150, maxReward: 300, successChance: 0.45, minFine: 50, maxFine: 100 },
  slut: { cooldownMs: 60 * 60 * 1000, minReward: 40, maxReward: 120, successChance: 0.5 }
};

const DEFAULT_ACTIVITY_MESSAGES = {
  work: {
    success: [
      "💼 {user}, jornada completada. Has ganado {amount} 🪙. Saldo: {balance} 🪙.",
      "🛠️ ¡Buen trabajo, {user}! Tu esfuerzo vale {amount} 🪙. Ahora tienes {balance} 🪙.",
      "📦 {user}, has terminado el turno y cobrado {amount} 🪙. Saldo total: {balance} 🪙.",
      "☕ Nómina lista para {user}: +{amount} 🪙. Tu monedero tiene {balance} 🪙.",
      "⭐ {user}, hoy has cumplido. Recibes {amount} 🪙 y te quedas con {balance} 🪙."
    ],
    failure: [
      "😓 {user}, hoy no ha salido el trabajo. Vuelve a intentarlo más tarde.",
      "📉 Mala jornada, {user}. Esta vez te vas sin cobrar.",
      "🧰 {user}, el turno ha sido complicado y no has conseguido recompensa.",
      "🌧️ Hoy no era tu día, {user}. No has ganado monedas.",
      "🕒 {user}, has terminado la jornada, pero esta vez no hay paga extra."
    ]
  },
  crime: {
    success: [
      "🕶️ {user}, ¡el golpe ha salido perfecto! Te llevas {amount} 🪙. Saldo: {balance} 🪙.",
      "💰 ¡Botín conseguido, {user}! Has ganado {amount} 🪙. Ahora tienes {balance} 🪙.",
      "🚗 {user}, has conseguido escapar con {amount} 🪙. Tu saldo es {balance} 🪙.",
      "🎯 Operación exitosa: {user} consigue {amount} 🪙. Saldo actual: {balance} 🪙.",
      "🥷 Nadie te ha detenido, {user}. Has conseguido {amount} 🪙."
    ],
    failure: [
      "🚨 {user}, te han descubierto y pagas {fine} 🪙 de multa. Saldo: {balance} 🪙.",
      "👮 ¡Alto ahí, {user}! La operación ha fallado. Multa: {fine} 🪙.",
      "🚔 {user}, la policía ha frustrado el golpe. Pierdes {fine} 🪙.",
      "📛 Mala suerte, {user}: te han pillado y la multa asciende a {fine} 🪙.",
      "⛓️ {user}, el plan salió mal. Has pagado {fine} 🪙 y te quedan {balance} 🪙."
    ]
  },
  slut: {
    success: [
      "🎉 {user}, ¡tu aventura ha salido genial! Ganas {amount} 🪙. Saldo: {balance} 🪙.",
      "🍀 Día de suerte para {user}: +{amount} 🪙. Ahora tienes {balance} 🪙.",
      "✨ {user}, has triunfado en tu actividad y recibes {amount} 🪙.",
      "🎊 ¡Premio para {user}! Has conseguido {amount} 🪙. Saldo: {balance} 🪙.",
      "🌟 {user}, la suerte está de tu lado. Te llevas {amount} 🪙."
    ],
    failure: [
      "😅 {user}, esta vez la suerte no te ha acompañado. ¡Otra será!",
      "🙈 Vaya, {user}... hoy no has conseguido monedas.",
      "🍂 No ha sido tu día, {user}. Esta aventura no da recompensa.",
      "🤷 {user}, el resultado no ha sido el esperado. No ganas monedas esta vez.",
      "🎭 Final inesperado para {user}: hoy te quedas sin premio."
    ]
  }
};

function pickActivityMessage(value, fallback) {
  const messages = Array.isArray(value) ? value : (typeof value === "string" ? [value] : []);
  const valid = messages.filter(message => typeof message === "string" && message.trim());
  const choices = valid.length ? valid : fallback;
  return choices[Math.floor(Math.random() * choices.length)];
}

function renderActivityMessage(template, values) {
  return String(template || "")
    .replaceAll("{user}", values.user)
    .replaceAll("{amount}", Number(values.amount || 0).toLocaleString("es-ES"))
    .replaceAll("{fine}", Number(values.fine || 0).toLocaleString("es-ES"))
    .replaceAll("{balance}", Number(values.balance || 0).toLocaleString("es-ES"))
    .replaceAll("{cooldown}", values.cooldown || "");
}

async function handleEconomyActivity(interaction, command) {
  const config = ACTIVITY_CONFIG[command];
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2) ON CONFLICT (guild_id,user_id) DO NOTHING",
      [interaction.guildId, interaction.user.id]
    );
    const walletResult = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
      [interaction.guildId, interaction.user.id]
    );
    const balanceBefore = Number(walletResult.rows[0].balance);
    const previous = await client.query(
      "SELECT claimed_at FROM economy_claims WHERE guild_id=$1 AND user_id=$2 AND claim_type=$3 ORDER BY claimed_at DESC LIMIT 1",
      [interaction.guildId, interaction.user.id, command]
    );
    const lastAttempt = previous.rows[0]?.claimed_at ? new Date(previous.rows[0].claimed_at) : null;
    const nextAttempt = lastAttempt ? new Date(lastAttempt.getTime() + config.cooldownMs) : null;
    if (nextAttempt && nextAttempt > new Date()) {
      await client.query("ROLLBACK");
      await interaction.reply({
        content: "Todavía no puedes volver a usar este comando. Podrás intentarlo <t:" + Math.floor(nextAttempt.getTime() / 1000) + ":R>.",
        ephemeral: true
      });
      return;
    }

    const success = Math.random() < config.successChance;
    const reward = success ? Math.floor(Math.random() * (config.maxReward - config.minReward + 1)) + config.minReward : 0;
    const requestedFine = command === "crime" && !success
      ? Math.floor(Math.random() * (config.maxFine - config.minFine + 1)) + config.minFine
      : 0;
    const fine = Math.min(balanceBefore, requestedFine);
    const delta = reward - fine;
    const balanceAfter = balanceBefore + delta;
    if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw new Error("Saldo de actividad no válido.");

    const claimKey = "activity:" + interaction.id;
    await client.query(
      "INSERT INTO economy_claims (guild_id,user_id,claim_type,claim_key,reward_amount) VALUES ($1,$2,$3,$4,$5)",
      [interaction.guildId, interaction.user.id, command, claimKey, reward]
    );
    if (delta !== 0) {
      await client.query(
        `INSERT INTO economy_transactions
         (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [interaction.guildId, interaction.user.id, delta, balanceAfter,
         command + (success ? "_reward" : "_fine"), command + ":" + interaction.id,
         JSON.stringify({ command, success, reward, fine })]
      );
      await client.query(
        `UPDATE economy_wallets SET balance=$3,
           lifetime_earned=lifetime_earned+$4,
           lifetime_spent=lifetime_spent+$5,
           updated_at=NOW()
         WHERE guild_id=$1 AND user_id=$2`,
        [interaction.guildId, interaction.user.id, balanceAfter, reward, fine]
      );
    }
    const settings = await client.query(
      "SELECT settings->'activities' AS activities FROM economy_settings WHERE guild_id=$1",
      [interaction.guildId]
    );
    const custom = settings.rows[0]?.activities?.[command] || {};
    const template = success
      ? pickActivityMessage(custom.success, DEFAULT_ACTIVITY_MESSAGES[command].success)
      : pickActivityMessage(custom.failure, DEFAULT_ACTIVITY_MESSAGES[command].failure);
    result = { success, reward, fine, balance: balanceAfter, template };
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  if (command === "work" && result.success) {
    await recordWeeklyMissionProgress({ guildId: interaction.guildId, userId: interaction.user.id, type: "work" });
  }
  await interaction.reply({
    content: renderActivityMessage(result.template, {
      user: interaction.user.toString(),
      amount: result.reward,
      fine: result.fine,
      balance: result.balance,
      cooldown: Math.round(config.cooldownMs / 60000) + " minutos"
    }),
    allowedMentions: { users: [interaction.user.id] }
  });
}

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
    .setName("missions")
    .setDescription("Consulta tus misiones semanales y su progreso.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("missionclaim")
    .setDescription("Reclama la recompensa de una misión completada.")
    .addStringOption(option => option.setName("mision").setDescription("Clave de la misión completada.").setRequired(true).addChoices(...WEEKLY_MISSIONS.map(m => ({ name: m.title, value: m.key }))))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("shop")
    .setDescription("Consulta los artículos disponibles en la tienda.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("buy")
    .setDescription("Compra un artículo de la tienda con tus monedas.")
    .addStringOption(option => option.setName("articulo").setDescription("Clave del artículo que quieres comprar.").setRequired(true))
    .addIntegerOption(option => option.setName("cantidad").setDescription("Unidades que quieres comprar.").setMinValue(1).setMaxValue(25).setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("inventory")
    .setDescription("Consulta los artículos que tienes guardados.")
    .toJSON(),
  new SlashCommandBuilder().setName("work").setDescription("Realiza una jornada de trabajo y gana monedas.").toJSON(),
  new SlashCommandBuilder().setName("crime").setDescription("Intenta conseguir monedas con un golpe arriesgado.").toJSON(),
  new SlashCommandBuilder().setName("slut").setDescription("Participa en una actividad de humor y gana monedas.").toJSON(),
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
    content: "Has transferido **" + amount.toLocaleString("es-ES") + " 🪙** a " + recipient.toString() +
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
  await recordWeeklyMissionProgress({ guildId: interaction.guildId, userId: interaction.user.id, type: "daily" });
  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle("¡Recompensa diaria recogida!")
    .setDescription("Has recibido **" + DAILY_REWARD.toLocaleString("es-ES") + " 🪙**.\nTu saldo ahora es **" + result.balance.toLocaleString("es-ES") + " 🪙**.")
    .setFooter({ text: "Puedes volver a recogerla dentro de 24 horas." });
  await interaction.reply({ embeds: [embed], ephemeral: false });
}

export async function handleEconomyInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (!["balance", "daily", "pay", "missions", "missionclaim", "shop", "buy", "inventory", "work", "crime", "slut"].includes(interaction.commandName)) return;
  try {
    if (interaction.commandName === "balance") await handleBalance(interaction);
    else if (interaction.commandName === "daily") await handleDaily(interaction);
    else if (interaction.commandName === "pay") await handlePay(interaction);
    else if (["work", "crime", "slut"].includes(interaction.commandName)) await handleEconomyActivity(interaction, interaction.commandName);
    else if (interaction.commandName === "missions") await handleMissions(interaction);
    else if (interaction.commandName === "missionclaim") await handleMissionClaim(interaction);
    else if (interaction.commandName === "shop") await handleShop(interaction);
    else if (interaction.commandName === "buy") await handleBuy(interaction);
    else await handleInventory(interaction);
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

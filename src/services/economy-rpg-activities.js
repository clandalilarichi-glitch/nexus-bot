import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordWeeklyMissionProgress } from "./economy.js";

const ACTIVITIES = {
  fish: {
    key: "fishing", type: "fishing", config: "fishing", cooldownKey: "fishing",
    defaultCooldown: 300, defaultXp: 10, mission: "fishing", emoji: "🎣", title: "¡Buena pesca!",
    description: "Has pescado", zoneDefault: "riverbank", disabledMessage: "La pesca RPG está desactivada en este servidor."
  },
  mine: {
    key: "mining", type: "mining", config: "mining", cooldownKey: "mining",
    defaultCooldown: 360, defaultXp: 14, mission: "mining", emoji: "⛏️", title: "¡Minerales extraídos!",
    description: "Has trabajado en", zoneDefault: "copper_mine", disabledMessage: "La minería RPG está desactivada en este servidor."
  },
  explore: {
    key: "exploration", type: "exploration", config: "exploration", cooldownKey: "exploration",
    defaultCooldown: 420, defaultXp: 16, mission: "exploration", emoji: "🧭", title: "¡Exploración completada!",
    description: "Has explorado", zoneDefault: "whispering_forest", disabledMessage: "La exploración RPG está desactivada en este servidor."
  },
  chop: {
    key: "woodcutting", type: "woodcutting", config: "woodcutting", cooldownKey: "woodcutting",
    defaultCooldown: 360, defaultXp: 12, mission: "woodcutting", emoji: "🪓", title: "¡Madera recolectada!",
    description: "Has talado árboles en", zoneDefault: "forest_grove", disabledMessage: "La tala RPG está desactivada en este servidor."
  }
};
export const economyRpgActivityCommandDefinitions = [
  new SlashCommandBuilder().setName("fish").setDescription("Pesca y consigue peces para tu inventario global.")
    .addStringOption(o => o.setName("zona").setDescription("Busca una zona de pesca disponible.").setRequired(false).setAutocomplete(true)).toJSON(),
  new SlashCommandBuilder().setName("mine").setDescription("Extrae minerales y materiales para tu inventario global.")
    .addStringOption(o => o.setName("zona").setDescription("Busca una mina disponible.").setRequired(false).setAutocomplete(true)).toJSON(),
  new SlashCommandBuilder().setName("explore").setDescription("Explora lugares y encuentra materiales y tesoros.")
    .addStringOption(o => o.setName("zona").setDescription("Busca un lugar para explorar.").setRequired(false).setAutocomplete(true)).toJSON(),
  new SlashCommandBuilder().setName("chop").setDescription("Tala árboles y consigue madera para tu inventario global.")
    .addStringOption(o => o.setName("zona").setDescription("Busca un bosque donde talar.").setRequired(false).setAutocomplete(true)).toJSON(),
  new SlashCommandBuilder().setName("zones").setDescription("Consulta las zonas RPG desbloqueadas y los requisitos de las demás.").toJSON(),
  new SlashCommandBuilder().setName("energy").setDescription("Consulta tu energía RPG y cuánto falta para recuperarla.").toJSON()
];

function chooseWeighted(rows) {
  const total = rows.reduce((sum, row) => sum + Number(row.drop_weight), 0);
  if (!total) return null;
  let roll = Math.random() * total;
  for (const row of rows) {
    roll -= Number(row.drop_weight);
    if (roll < 0) return row;
  }
  return rows[rows.length - 1] || null;
}

async function runActivity(interaction, commandName, activity) {
  const locationKey = interaction.options.getString("zona") || activity.zoneDefault;
  const userId = interaction.user.id;
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    const guildSettings = await client.query("SELECT settings FROM economy_settings WHERE guild_id=$1", [interaction.guildId]);
    const rpgConfig = guildSettings.rows[0]?.settings?.rpg || { enabled: true, activities: {} };
    const activityConfig = rpgConfig.activities?.[activity.config] || {
      enabled: true, cooldown_seconds: activity.defaultCooldown, reward_xp: activity.defaultXp
    };
    if (rpgConfig.enabled === false || activityConfig.enabled === false) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: activity.disabledMessage, ephemeral: true });
      return;
    }
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query(
      "INSERT INTO economy_global_cooldowns (user_id,activity_key,last_used_at,expires_at) VALUES ($1,$2,NOW(),NOW()) ON CONFLICT DO NOTHING",
      [userId,activity.cooldownKey]
    );
    const cooldown = await client.query(
      "SELECT expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key=$2 FOR UPDATE",
      [userId,activity.cooldownKey]
    );
    if (new Date(cooldown.rows[0].expires_at) > new Date()) {
      await client.query("ROLLBACK");
      const timestamp = Math.floor(new Date(cooldown.rows[0].expires_at).getTime() / 1000);
      await interaction.reply({ content: "Necesitas descansar antes de repetir esta actividad. Podrás intentarlo <t:" + timestamp + ":R>.", ephemeral: true });
      return;
    }
    const location = await client.query(
      "SELECT location_key,name,cooldown_seconds,required_level,energy_cost,metadata FROM economy_locations WHERE location_key=$1 AND activity_type=$2 AND active=TRUE",
      [locationKey,activity.type]
    );
    if (!location.rowCount) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "Esa zona no está disponible para esta actividad.", ephemeral: true });
      return;
    }
    const profile = await client.query("SELECT level,xp,energy,max_energy,energy_updated_at FROM economy_profiles WHERE user_id=$1 FOR UPDATE", [userId]);
    if (Number(profile.rows[0].level) < Number(location.rows[0].required_level)) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "Necesitas alcanzar el nivel " + location.rows[0].required_level + " para acceder a esta zona.", ephemeral: true });
      return;
    }
    const profileRow = profile.rows[0];
    const energyNow = Date.now();
    const energyUpdatedAt = new Date(profileRow.energy_updated_at).getTime();
    const energyIntervals = Math.max(0, Math.floor((energyNow - energyUpdatedAt) / 300000));
    const maxEnergy = Number(profileRow.max_energy);
    const recoveredEnergy = Math.min(maxEnergy, Number(profileRow.energy) + energyIntervals);
    const energyTimestamp = recoveredEnergy >= maxEnergy
      ? new Date(energyNow)
      : new Date(energyUpdatedAt + energyIntervals * 300000);
    const energyCost = Number(location.rows[0].energy_cost || 0);
    const requiredLocationTool = location.rows[0].metadata?.required_tool_key;
    if (requiredLocationTool) {
      const ownedTool = await client.query(
        `SELECT 1
         WHERE EXISTS (
           SELECT 1 FROM economy_global_inventory
           WHERE user_id=$1 AND item_key=$2 AND quantity>0
         ) OR EXISTS (
           SELECT 1 FROM economy_item_instances
           WHERE user_id=$1 AND item_key=$2 AND (durability IS NULL OR durability>0)
         )`,
        [userId, requiredLocationTool]
      );
      if (!ownedTool.rowCount) {
        await client.query("ROLLBACK");
        await interaction.reply({ content: "Para acceder a esta zona necesitas la herramienta **" + requiredLocationTool + "**.", ephemeral: true });
        return;
      }
    }
    const prerequisite = location.rows[0].metadata?.requires_location_key;
    if (prerequisite) {
      const prerequisiteUnlock = await client.query(
        "SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",
        [userId,prerequisite]
      );
      if (!prerequisiteUnlock.rowCount) {
        await client.query("ROLLBACK");
        await interaction.reply({ content: "Esta zona está bloqueada. Primero debes desbloquear la zona requerida: **" + prerequisite + "**.", ephemeral: true });
        return;
      }
    }
    const unlocked = await client.query(
      "SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",
      [userId,locationKey]
    );
    if (!unlocked.rowCount) {
      await client.query(
        "INSERT INTO economy_user_locations (user_id,location_key) VALUES ($1,$2) ON CONFLICT DO NOTHING",
        [userId,locationKey]
      );
    }
    const loot = await client.query(
      `SELECT l.item_key,l.min_quantity,l.max_quantity,l.drop_weight,l.required_tool_key,i.name,i.rarity
       FROM economy_loot_tables l JOIN economy_items i USING(item_key)
       WHERE l.location_key=$1 AND i.active=TRUE
         AND (
           l.required_tool_key IS NULL
           OR EXISTS (SELECT 1 FROM economy_global_inventory gi
                      WHERE gi.user_id=$2 AND gi.item_key=l.required_tool_key AND gi.quantity>0)
           OR EXISTS (SELECT 1 FROM economy_item_instances ii
                      WHERE ii.user_id=$2 AND ii.item_key=l.required_tool_key
                        AND (ii.durability IS NULL OR ii.durability>0))
         )`,
      [locationKey,userId]
    );
    const selected = chooseWeighted(loot.rows);
    if (!selected) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "No tienes las herramientas necesarias para obtener las recompensas de esta zona.", ephemeral: true });
      return;
    }
    if (recoveredEnergy < energyCost) {
      await client.query(
        "UPDATE economy_profiles SET energy=$2,energy_updated_at=$3 WHERE user_id=$1",
        [userId,recoveredEnergy,energyTimestamp]
      );
      await client.query("COMMIT");
      const missing = energyCost - recoveredEnergy;
      await interaction.reply({
        content: "No tienes suficiente energía para esta actividad. Tienes **" + recoveredEnergy + "/" + maxEnergy + "** y necesitas **" + energyCost + "**. Te faltan **" + missing + "** puntos; recuperas 1 cada 5 minutos.",
        ephemeral: true
      });
      return;
    }
    const quantity = Number(selected.min_quantity) + Math.floor(Math.random() * (Number(selected.max_quantity) - Number(selected.min_quantity) + 1));
    await client.query(
      "INSERT INTO economy_global_inventory (user_id,item_key,quantity) VALUES ($1,$2,$3) ON CONFLICT (user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",
      [userId,selected.item_key,quantity]
    );
    const xpGain = Number.isSafeInteger(activityConfig.reward_xp) ? activityConfig.reward_xp : activity.defaultXp;
    const newXp = Number(profile.rows[0].xp) + xpGain;
    const newLevel = Math.max(1,Math.floor(Math.sqrt(newXp / 100)) + 1);
    const energyAfter = recoveredEnergy - energyCost;
    await client.query(
      "UPDATE economy_profiles SET xp=$2,level=$3,energy=$4,energy_updated_at=$5,updated_at=NOW() WHERE user_id=$1",
      [userId,newXp,newLevel,energyAfter,energyTimestamp]
    );
    const cooldownSeconds = Number.isSafeInteger(activityConfig.cooldown_seconds)
      ? activityConfig.cooldown_seconds : Number(location.rows[0].cooldown_seconds);
    await client.query(
      "UPDATE economy_global_cooldowns SET last_used_at=NOW(),expires_at=NOW()+($3::integer * INTERVAL '1 second'),metadata=$4::jsonb WHERE user_id=$1 AND activity_key=$2",
      [userId,activity.cooldownKey,cooldownSeconds,JSON.stringify({locationKey})]
    );
    await client.query("COMMIT");
    result = {
      location: location.rows[0].name, item: selected.name, rarity: selected.rarity, quantity,
      xpGain, level: newLevel, levelUp: newLevel > Number(profile.rows[0].level),
      energy: energyAfter, maxEnergy, energyCost
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await recordWeeklyMissionProgress({
    guildId: interaction.guildId, userId, type: activity.mission,
    amount: commandName === "explore" ? 1 : result.quantity
  });
  const embed = new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle(activity.emoji + " " + activity.title)
    .setDescription(activity.description + " **" + result.location + "** y conseguido **" + result.quantity + " × " + result.item + "**.")
    .addFields(
      { name: "Rareza", value: result.rarity, inline: true },
      { name: "Experiencia", value: "+" + result.xpGain + " XP", inline: true },
      { name: "Nivel", value: String(result.level) + (result.levelUp ? " · ¡Subiste de nivel!" : ""), inline: true },
      { name: "Energía", value: result.energy + "/" + result.maxEnergy + " (−" + result.energyCost + ")", inline: true }
    )
    .setFooter({ text: "Tu inventario y progreso son globales entre servidores." });
  await interaction.reply({ embeds: [embed] });
}

async function showRpgEnergy(interaction) {
  const userId = interaction.user.id;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const profile = await client.query(
      "SELECT energy,max_energy,energy_updated_at FROM economy_profiles WHERE user_id=$1 FOR UPDATE",
      [userId]
    );
    const row = profile.rows[0];
    const now = Date.now();
    const updatedAt = new Date(row.energy_updated_at).getTime();
    const intervals = Math.max(0, Math.floor((now - updatedAt) / 300000));
    const maxEnergy = Number(row.max_energy);
    const energy = Math.min(maxEnergy, Number(row.energy) + intervals);
    const timestamp = energy >= maxEnergy ? new Date(now) : new Date(updatedAt + intervals * 300000);
    await client.query(
      "UPDATE economy_profiles SET energy=$2,energy_updated_at=$3 WHERE user_id=$1",
      [userId,energy,timestamp]
    );
    await client.query("COMMIT");
    const remaining = Math.max(0, 300000 - (now - timestamp.getTime()));
    const nextPoint = energy >= maxEnergy ? "Energía completa" : "Siguiente punto en **" + Math.ceil(remaining / 60000) + " min**";
    const fullMinutes = Math.max(0, (maxEnergy - energy) * 5);
    const embed = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle("⚡ Tu energía RPG")
      .setDescription("Energía disponible: **" + energy + "/" + maxEnergy + "**\n" + nextPoint + "\nTiempo aproximado para llenarla: **" + fullMinutes + " min**.")
      .setFooter({ text: "La energía es global y se comparte entre todos tus servidores." });
    await interaction.reply({ embeds: [embed], ephemeral: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function showRpgZones(interaction) {
  const userId = interaction.user.id;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const profile = await client.query("SELECT level FROM economy_profiles WHERE user_id=$1 FOR UPDATE", [userId]);
    const zones = await client.query(
      `SELECT l.location_key,l.name,l.description,l.activity_type,l.required_level,
              l.energy_cost,l.cooldown_seconds,l.metadata,(u.location_key IS NOT NULL) AS unlocked
       FROM economy_locations l
       LEFT JOIN economy_user_locations u ON u.location_key=l.location_key AND u.user_id=$1
       WHERE l.active=TRUE ORDER BY l.required_level,l.name`,
      [userId]
    );
    await client.query("COMMIT");
    const level = Number(profile.rows[0].level);
    const lines = zones.rows.map(zone => {
      const prerequisite = zone.metadata?.requires_location_key;
      const requiredTool = zone.metadata?.required_tool_key;
      const prerequisiteZone = prerequisite ? zones.rows.find(item => item.location_key === prerequisite) : null;
      const levelReady = level >= Number(zone.required_level);
      const prerequisiteReady = !prerequisite || Boolean(prerequisiteZone?.unlocked);
      const status = zone.unlocked ? "🟢 Desbloqueada"
        : !levelReady ? "🔒 Requiere nivel " + zone.required_level
        : !prerequisiteReady ? "🔒 Requiere desbloquear " + (prerequisiteZone?.name || prerequisite)
        : "🟡 Disponible: se desbloquea al entrar por primera vez";
      const requirements = ["Nivel " + zone.required_level,"Energía " + zone.energy_cost,
        requiredTool ? "Herramienta: " + requiredTool : "Sin herramienta obligatoria",
        "Enfriamiento " + zone.cooldown_seconds + " s"];
      return "**" + zone.name + "** · " + zone.activity_type + "\n" + status + "\n" + requirements.join(" · ");
    });
    const embed = new EmbedBuilder().setColor(0x3498db).setTitle("🗺️ Tus zonas RPG")
      .setDescription("Nivel actual: **" + level + "**\n\n" + (lines.join("\n\n") || "Todavía no hay zonas disponibles."));
    embed.setFooter({ text: "Las zonas y desbloqueos se comparten entre todos tus servidores." });
    await interaction.reply({ embeds: [embed], ephemeral: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

async function autocompleteRpgZones(interaction) {
  const activity = ACTIVITIES[interaction.commandName];
  if (!activity) return;
  const focused = String(interaction.options.getFocused() || "").trim();
  try {
    const result = await pool.query(
      `SELECT location_key,name,required_level
       FROM economy_locations
       WHERE activity_type=$1 AND active=TRUE
         AND ($2='' OR name ILIKE $3 OR location_key ILIKE $3)
       ORDER BY required_level,name
       LIMIT 25`,
      [activity.type,focused,\x27%\x27 + focused + \x27%\x27]
    );
    await interaction.respond(result.rows.map(zone => ({
      name: (zone.name + " · Nivel " + zone.required_level).slice(0,100),
      value: zone.location_key
    })));
  } catch (error) {
    console.error("[ECONOMÍA RPG] Error buscando zonas:", error);
    await interaction.respond([]);
  }
}

export async function handleEconomyRpgActivityInteraction(interaction) {
  if (interaction.isAutocomplete()) {
    await autocompleteRpgZones(interaction);
    return;
  }
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (interaction.commandName === "energy") {
    try { await showRpgEnergy(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error mostrando energía:", error);
      await interaction.reply({ content: "No se pudo consultar tu energía RPG.", ephemeral: true }).catch(() => {});
    }
    return;
  }
  if (interaction.commandName === "zones") {
    try { await showRpgZones(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error mostrando zonas:", error);
      await interaction.reply({ content: "No se pudieron consultar las zonas RPG.", ephemeral: true }).catch(() => {});
    }
    return;
  }
  const activity = ACTIVITIES[interaction.commandName];
  if (!activity) return;
  try {
    await runActivity(interaction,interaction.commandName,activity);
  } catch (error) {
    console.error("[ECONOMÍA RPG] Error en " + interaction.commandName + ":",error);
    const message = "No se pudo completar esta actividad. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) await interaction.followUp({ content: message,ephemeral: true }).catch(() => {});
    else await interaction.reply({ content: message,ephemeral: true }).catch(() => {});
  }
}

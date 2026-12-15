import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordWeeklyMissionProgress } from "./economy.js";

const FISHING_ZONES = [{ name: "Ribera tranquila", value: "riverbank" }];

export const economyRpgActivityCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("fish")
    .setDescription("Pesca y consigue peces para tu inventario global.")
    .addStringOption(option => option.setName("zona").setDescription("Zona donde quieres pescar.").setRequired(false)
      .addChoices(...FISHING_ZONES))
    .toJSON()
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

async function fish(interaction) {
  const locationKey = interaction.options.getString("zona") || "riverbank";
  const userId = interaction.user.id;
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    const guildSettings = await client.query("SELECT settings FROM economy_settings WHERE guild_id=$1", [interaction.guildId]);
    const rpgConfig = guildSettings.rows[0]?.settings?.rpg || { enabled: true, activities: {} };
    const fishingConfig = rpgConfig.activities?.fishing || { enabled: true, cooldown_seconds: 300, reward_xp: 10 };
    if (rpgConfig.enabled === false || fishingConfig.enabled === false) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "La pesca RPG está desactivada en este servidor.", ephemeral: true });
      return;
    }
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_cooldowns (user_id,activity_key,last_used_at,expires_at) VALUES ($1,'fishing',NOW(),NOW()) ON CONFLICT DO NOTHING", [userId]);
    const cooldown = await client.query(
      "SELECT expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key='fishing' FOR UPDATE",
      [userId]
    );
    if (new Date(cooldown.rows[0].expires_at) > new Date()) {
      await client.query("ROLLBACK");
      const timestamp = Math.floor(new Date(cooldown.rows[0].expires_at).getTime() / 1000);
      await interaction.reply({ content: "Necesitas descansar antes de volver a pescar. Podrás intentarlo <t:" + timestamp + ":R>.", ephemeral: true });
      return;
    }
    const location = await client.query(
      "SELECT location_key,name,cooldown_seconds,required_level FROM economy_locations WHERE location_key=$1 AND activity_type='fishing' AND active=TRUE",
      [locationKey]
    );
    if (!location.rowCount) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "Esa zona de pesca no está disponible.", ephemeral: true });
      return;
    }
    const profile = await client.query("SELECT level,xp FROM economy_profiles WHERE user_id=$1 FOR UPDATE", [userId]);
    if (Number(profile.rows[0].level) < Number(location.rows[0].required_level)) {
      await client.query("ROLLBACK");
      await interaction.reply({ content: "Necesitas alcanzar el nivel " + location.rows[0].required_level + " para pescar aquí.", ephemeral: true });
      return;
    }
    await client.query(
      "INSERT INTO economy_user_locations (user_id,location_key) VALUES ($1,$2) ON CONFLICT DO NOTHING",
      [userId,locationKey]
    );
    const loot = await client.query(
      "SELECT l.item_key,l.min_quantity,l.max_quantity,l.drop_weight,i.name,i.rarity,i.description FROM economy_loot_tables l JOIN economy_items i USING(item_key) WHERE l.location_key=$1 AND i.active=TRUE",
      [locationKey]
    );
    const selected = chooseWeighted(loot.rows);
    if (!selected) throw new Error("La zona no tiene una tabla de capturas configurada.");
    const quantity = Number(selected.min_quantity) + Math.floor(Math.random() * (Number(selected.max_quantity) - Number(selected.min_quantity) + 1));
    await client.query(
      "INSERT INTO economy_global_inventory (user_id,item_key,quantity) VALUES ($1,$2,$3) ON CONFLICT (user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",
      [userId,selected.item_key,quantity]
    );
    const xpGain = Number.isSafeInteger(fishingConfig.reward_xp) ? fishingConfig.reward_xp : 10;
    const newXp = Number(profile.rows[0].xp) + xpGain;
    const newLevel = Math.max(1, Math.floor(Math.sqrt(newXp / 100)) + 1);
    await client.query("UPDATE economy_profiles SET xp=$2,level=$3,updated_at=NOW() WHERE user_id=$1", [userId,newXp,newLevel]);
    await client.query(
      "UPDATE economy_global_cooldowns SET last_used_at=NOW(),expires_at=NOW()+($2::integer * INTERVAL '1 second'),metadata=$3::jsonb WHERE user_id=$1 AND activity_key='fishing'",
      [userId,Number.isSafeInteger(fishingConfig.cooldown_seconds) ? fishingConfig.cooldown_seconds : Number(location.rows[0].cooldown_seconds),JSON.stringify({locationKey})]
    );
    await client.query("COMMIT");
    result = { location: location.rows[0].name, item: selected.name, rarity: selected.rarity, quantity, xpGain, level: newLevel, levelUp: newLevel > Number(profile.rows[0].level) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await recordWeeklyMissionProgress({ guildId: interaction.guildId, userId, type: "fishing", amount: result.quantity });
  const embed = new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle("🎣 ¡Buena pesca!")
    .setDescription("Has pescado en **" + result.location + "** y conseguido **" + result.quantity + " × " + result.item + "**.")
    .addFields(
      { name: "Rareza", value: result.rarity, inline: true },
      { name: "Experiencia", value: "+" + result.xpGain + " XP", inline: true },
      { name: "Nivel", value: String(result.level) + (result.levelUp ? " · ¡Subiste de nivel!" : ""), inline: true }
    )
    .setFooter({ text: "Tu inventario y progreso son globales entre servidores." });
  await interaction.reply({ embeds: [embed] });
}

export async function handleEconomyRpgActivityInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild() || interaction.commandName !== "fish") return;
  try {
    await fish(interaction);
  } catch (error) {
    console.error("[ECONOMÍA RPG] Error en pesca:", error);
    const message = "No se pudo completar la pesca. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) await interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
    else await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
  }
}

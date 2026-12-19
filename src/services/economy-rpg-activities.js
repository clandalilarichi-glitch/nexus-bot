import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordWeeklyMissionProgress } from "./economy.js";

async function isRpgCraftingEnabled(guildId) {
  const result = await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1", [guildId]);
  const rpg = result.rows[0]?.settings?.rpg;
  return rpg?.enabled !== false && rpg?.activities?.crafting?.enabled !== false;
}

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
  },
  hunt: {
    key: "hunting", type: "hunting", config: "hunting", cooldownKey: "hunting",
    defaultCooldown: 900, defaultXp: 24, mission: "hunting", emoji: "🏹", title: "¡Cacería completada!",
    description: "Has completado una cacería en", zoneDefault: "starter_hunting_grounds", disabledMessage: "Las cacerías RPG están desactivadas en este servidor."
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
  new SlashCommandBuilder().setName("hunt").setDescription("Caza criaturas y consigue botines para tu inventario global.")
    .addStringOption(o => o.setName("zona").setDescription("Busca una zona de cacería disponible.").setRequired(false).setAutocomplete(true)).toJSON(),
  new SlashCommandBuilder().setName("zones").setDescription("Consulta las zonas RPG desbloqueadas y los requisitos de las demás.").toJSON(),
  new SlashCommandBuilder().setName("energy").setDescription("Consulta tu energía RPG y cuánto falta para recuperarla.").toJSON(),
  new SlashCommandBuilder().setName("recipes").setDescription("Consulta las recetas disponibles en el taller RPG.").toJSON(),
  new SlashCommandBuilder().setName("craft").setDescription("Fabrica un objeto usando los materiales de tu inventario global.")
    .addStringOption(o => o.setName("receta").setDescription("Receta que quieres fabricar.").setRequired(true).setAutocomplete(true))
    .addIntegerOption(o => o.setName("cantidad").setDescription("Número de veces que quieres fabricar.").setMinValue(1).setMaxValue(10).setRequired(false)).toJSON(),
  new SlashCommandBuilder().setName("repair").setDescription("Repara una herramienta usando materiales de tu inventario global.")
    .addStringOption(o => o.setName("herramienta").setDescription("Herramienta que quieres reparar.").setRequired(true).setAutocomplete(true)).toJSON(),
  new SlashCommandBuilder().setName("upgrade").setDescription("Mejora una herramienta para aumentar su nivel y durabilidad.")
    .addStringOption(o => o.setName("herramienta").setDescription("Herramienta que quieres mejorar.").setRequired(true).setAutocomplete(true)).toJSON()
];

function chooseWeighted(rows, toolLevel = 0) {
  const adjusted = rows.map(row => {
    const rarity = String(row.rarity || "common").toLowerCase();
    const rareTier = ["uncommon","rare","epic","legendary","mythic"].includes(rarity);
    return { row, weight: Number(row.drop_weight) * (rareTier ? 1 + Math.min(5,toolLevel) * 0.04 : 1) };
  });
  const total = adjusted.reduce((sum, entry) => sum + entry.weight, 0);
  if (!total) return null;
  let roll = Math.random() * total;
  for (const entry of adjusted) {
    roll -= entry.weight;
    if (roll < 0) return entry.row;
  }
  return adjusted[adjusted.length - 1]?.row || null;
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
      await replyEmbed(interaction, { content: activity.disabledMessage, ephemeral: true });
      return;
    }
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const zoneCooldownKey = activity.cooldownKey + ":zone:" + locationKey;
    await client.query(
      "INSERT INTO economy_global_cooldowns (user_id,activity_key,last_used_at,expires_at) VALUES ($1,$2,NOW(),NOW()),($1,$3,NOW(),NOW()) ON CONFLICT DO NOTHING",
      [userId,activity.cooldownKey,zoneCooldownKey]
    );
    const cooldowns = await client.query(
      "SELECT activity_key,expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key=ANY($2::varchar[]) ORDER BY activity_key FOR UPDATE",
      [userId,[activity.cooldownKey,zoneCooldownKey]]
    );
    const now = Date.now();
    const activeCooldown = cooldowns.rows
      .map(row => new Date(row.expires_at))
      .filter(expiry => expiry.getTime() > now)
      .sort((left,right) => right.getTime()-left.getTime())[0];
    if (activeCooldown) {
      await client.query("ROLLBACK");
      const timestamp = Math.floor(activeCooldown.getTime() / 1000);
      await replyEmbed(interaction, { content: "Necesitas descansar antes de repetir esta actividad en esta zona. Podrás intentarlo <t:" + timestamp + ":R>.", ephemeral: true });
      return;
    }
    const location = await client.query(
      "SELECT location_key,name,cooldown_seconds,required_level,energy_cost,metadata FROM economy_locations WHERE location_key=$1 AND activity_type=$2 AND active=TRUE",
      [locationKey,activity.type]
    );
    if (!location.rowCount) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, { content: "Esa zona no está disponible para esta actividad.", ephemeral: true });
      return;
    }
    const profile = await client.query("SELECT level,xp,energy,max_energy,energy_updated_at FROM economy_profiles WHERE user_id=$1 FOR UPDATE", [userId]);
    if (Number(profile.rows[0].level) < Number(location.rows[0].required_level)) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, { content: "Necesitas alcanzar el nivel " + location.rows[0].required_level + " para acceder a esta zona.", ephemeral: true });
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
    const activityToolKey = {
      fishing: "tool_wooden_rod",
      mining: "tool_wooden_pickaxe",
      woodcutting: "tool_wooden_axe"
    }[activity.type];
    const toolKey = requiredLocationTool || activityToolKey;
    let toolInstance = null;
    if (toolKey) {
      const ownedTool = await client.query(
        `SELECT instance_id,durability,max_durability,upgrade_level
         FROM economy_item_instances
         WHERE user_id=$1 AND item_key=$2 AND market_listing_id IS NULL AND (durability IS NULL OR durability>0)
         ORDER BY durability DESC NULLS FIRST,upgrade_level DESC,acquired_at
         LIMIT 1 FOR UPDATE`,
        [userId, toolKey]
      );
      if (requiredLocationTool && !ownedTool.rowCount) {
        await client.query("ROLLBACK");
        await replyEmbed(interaction, {
          content: "Esta zona requiere una herramienta fabricada: **" + requiredLocationTool + "**. Consulta `/recipes` y fabrícala con `/craft`.",
          ephemeral: true
        });
        return;
      }
      toolInstance = ownedTool.rows[0] || null;
    }
    const prerequisite = location.rows[0].metadata?.requires_location_key;
    if (prerequisite) {
      const prerequisiteUnlock = await client.query(
        "SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",
        [userId,prerequisite]
      );
      if (!prerequisiteUnlock.rowCount) {
        await client.query("ROLLBACK");
        await replyEmbed(interaction, { content: "Esta zona está bloqueada. Primero debes desbloquear la zona requerida: **" + prerequisite + "**.", ephemeral: true });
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
                      WHERE ii.user_id=$2 AND ii.item_key=l.required_tool_key AND ii.market_listing_id IS NULL
                        AND (ii.durability IS NULL OR ii.durability>0))
         )`,
      [locationKey,userId]
    );
    const toolLevel = Math.min(5,Math.max(0,Number(toolInstance?.upgrade_level || 0)));
    const selected = chooseWeighted(loot.rows,toolLevel);
    if (!selected) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, { content: "No tienes las herramientas necesarias para obtener las recompensas de esta zona.", ephemeral: true });
      return;
    }
    if (recoveredEnergy < energyCost) {
      await client.query(
        "UPDATE economy_profiles SET energy=$2,energy_updated_at=$3 WHERE user_id=$1",
        [userId,recoveredEnergy,energyTimestamp]
      );
      await client.query("COMMIT");
      const missing = energyCost - recoveredEnergy;
      await replyEmbed(interaction, {
        content: "No tienes suficiente energía para esta actividad. Tienes **" + recoveredEnergy + "/" + maxEnergy + "** y necesitas **" + energyCost + "**. Te faltan **" + missing + "** puntos; recuperas 1 cada 5 minutos.",
        ephemeral: true
      });
      return;
    }
    if (toolInstance?.instance_id && toolInstance.durability !== null) {
      await client.query(
        "UPDATE economy_item_instances SET durability=GREATEST(0,durability-1) WHERE instance_id=$1 AND market_listing_id IS NULL",
        [toolInstance.instance_id]
      );
    }
    let quantity = Number(selected.min_quantity) + Math.floor(Math.random() * (Number(selected.max_quantity) - Number(selected.min_quantity) + 1));
    const extraYieldChance = Math.min(0.5,toolLevel * 0.1);
    const bonusYield = toolLevel > 0 && Math.random() < extraYieldChance;
    if (bonusYield) quantity += 1;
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
    const activityCooldownSeconds = Number.isSafeInteger(activityConfig.cooldown_seconds)
      ? activityConfig.cooldown_seconds : activity.defaultCooldown;
    const zoneCooldownSeconds = Number(location.rows[0].cooldown_seconds);
    await client.query(
      "UPDATE economy_global_cooldowns SET last_used_at=NOW(),expires_at=NOW()+($3::integer * INTERVAL '1 second'),metadata=$4::jsonb WHERE user_id=$1 AND activity_key=$2",
      [userId,activity.cooldownKey,activityCooldownSeconds,JSON.stringify({locationKey})]
    );
    await client.query(
      "UPDATE economy_global_cooldowns SET last_used_at=NOW(),expires_at=NOW()+($3::integer * INTERVAL '1 second'),metadata=$4::jsonb WHERE user_id=$1 AND activity_key=$2",
      [userId,zoneCooldownKey,zoneCooldownSeconds,JSON.stringify({locationKey})]
    );
    await client.query("COMMIT");
    result = {
      location: location.rows[0].name, item: selected.name, rarity: selected.rarity, quantity,
      xpGain, level: newLevel, levelUp: newLevel > Number(profile.rows[0].level),
      energy: energyAfter, maxEnergy, energyCost,
      toolDurability: toolInstance?.durability === null || toolInstance?.durability === undefined
        ? null : Math.max(0,Number(toolInstance.durability)-1),
      toolMaxDurability: toolInstance?.max_durability ?? null,
      toolLevel,
      bonusYield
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
  const toolBonusText = result.toolLevel > 0
    ? "\n**Bonificación herramienta nivel " + result.toolLevel + ":** +" + (result.toolLevel * 4) + "% de peso para botines poco comunes o superiores y " + (result.toolLevel * 10) + "% de probabilidad de una unidad extra."
    : "";
  const embed = new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle(activity.emoji + " " + activity.title)
    .setDescription(activity.description + " **" + result.location + "** y conseguido **" + result.quantity + " × " + result.item + "**." + (result.bonusYield ? "\n¡La herramienta ha conseguido una unidad adicional!" : "") + toolBonusText)
    .addFields(
      { name: "Rareza", value: result.rarity, inline: true },
      { name: "Experiencia", value: "+" + result.xpGain + " XP", inline: true },
      { name: "Nivel", value: String(result.level) + (result.levelUp ? " · ¡Subiste de nivel!" : ""), inline: true },
      { name: "Energía", value: result.energy + "/" + result.maxEnergy + " (−" + result.energyCost + ")", inline: true },
      ...(result.toolDurability === null ? [] : [{ name: "Durabilidad herramienta", value: result.toolDurability + "/" + result.toolMaxDurability, inline: true }])
    )
    .setFooter({ text: "Tu inventario y progreso son globales entre servidores." });
  await replyEmbed(interaction, { embeds: [embed] });
}

async function showRpgRecipes(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await replyEmbed(interaction, { content: "La fabricación RPG está desactivada en este servidor.", ephemeral: true });
    return;
  }
  const result = await pool.query(
    `SELECT r.recipe_key,r.required_level,r.output_quantity,i.name,i.rarity,
            COALESCE(json_agg(json_build_object('name',ingredient.name,'quantity',ri.quantity)
              ORDER BY ingredient.name) FILTER (WHERE ri.item_key IS NOT NULL),'[]'::json) AS ingredients
     FROM economy_recipes r
     JOIN economy_items i ON i.item_key=r.output_item_key
     LEFT JOIN economy_recipe_ingredients ri ON ri.recipe_key=r.recipe_key
     LEFT JOIN economy_items ingredient ON ingredient.item_key=ri.item_key
     WHERE r.active=TRUE AND i.active=TRUE
     GROUP BY r.recipe_key,i.name,i.rarity
     ORDER BY r.required_level,i.name`
  );
  if (!result.rowCount) {
    await replyEmbed(interaction, { content: "Todavía no hay recetas disponibles en el taller.", ephemeral: true });
    return;
  }
  const lines = result.rows.map(recipe => {
    const ingredients = recipe.ingredients.map(item => item.quantity + " × " + item.name).join(", ");
    return "**" + recipe.recipe_key + "** · " + recipe.name + " (" + recipe.rarity + ")\nNivel " +
      recipe.required_level + " · Necesitas: " + ingredients;
  });
  await replyEmbed(interaction, { content: "🛠️ **Recetario del taller RPG**\nUsa `/craft receta cantidad` para fabricar.\n\n" + lines.join("\n\n"), ephemeral: true });
}

async function autocompleteRpgRecipes(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await interaction.respond([]);
    return;
  }
  const focused = String(interaction.options.getFocused() || "").trim();
  try {
    const result = await pool.query(
      `SELECT r.recipe_key,i.name,r.required_level
       FROM economy_recipes r JOIN economy_items i ON i.item_key=r.output_item_key
       WHERE r.active=TRUE AND i.active=TRUE
         AND ($1='' OR r.recipe_key ILIKE $2 OR i.name ILIKE $2)
       ORDER BY r.required_level,i.name LIMIT 25`,
      [focused, "%" + focused + "%"]
    );
    await interaction.respond(result.rows.map(row => ({
      name: (row.name + " · Nivel " + row.required_level).slice(0,100),
      value: row.recipe_key
    })));
  } catch (error) {
    console.error("[ECONOMÍA RPG] Error buscando recetas:", error);
    await interaction.respond([]);
  }
}

async function craftRpgItem(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await replyEmbed(interaction, { content: "La fabricación RPG está desactivada en este servidor.", ephemeral: true });
    return;
  }
  const recipeKey = interaction.options.getString("receta", true);
  const batches = interaction.options.getInteger("cantidad") || 1;
  const userId = interaction.user.id;
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const profile = await client.query("SELECT level FROM economy_profiles WHERE user_id=$1 FOR UPDATE", [userId]);
    const recipeResult = await client.query(
      `SELECT r.recipe_key,r.output_item_key,r.output_quantity,r.required_level,r.metadata,
              i.name,i.item_type,i.rarity,i.metadata AS item_metadata
       FROM economy_recipes r JOIN economy_items i ON i.item_key=r.output_item_key
       WHERE r.recipe_key=$1 AND r.active=TRUE AND i.active=TRUE FOR UPDATE OF r`,
      [recipeKey]
    );
    if (!recipeResult.rowCount) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, { content: "Esa receta no existe o está desactivada. Consulta `/recipes`.", ephemeral: true });
      return;
    }
    const recipe = recipeResult.rows[0];
    const requestedOutputQuantity = Number(recipe.output_quantity) * batches;
    if (!Number.isSafeInteger(requestedOutputQuantity) ||
        requestedOutputQuantity > (recipe.item_type === "tool" ? 10 : 1000)) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"La cantidad total solicitada supera el límite seguro de fabricación. Reduce las tandas o contacta con un administrador.",ephemeral:true});
      return;
    }
    if (["egg","pet"].includes(recipe.item_type)) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Esta receta produce un huevo o una mascota, y ese resultado todavía no está habilitado en el taller. Se gestiona desde el sistema de mascotas.",ephemeral:true});
      return;
    }
    if (Number(profile.rows[0].level) < Number(recipe.required_level)) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, { content: "Necesitas nivel " + recipe.required_level + " para fabricar **" + recipe.name + "**.", ephemeral: true });
      return;
    }
    const ingredients = await client.query(
      `SELECT ri.item_key,ri.quantity,i.name,gi.quantity AS owned
       FROM economy_recipe_ingredients ri
       JOIN economy_items i ON i.item_key=ri.item_key
       LEFT JOIN economy_global_inventory gi ON gi.user_id=$1 AND gi.item_key=ri.item_key
       WHERE ri.recipe_key=$2 ORDER BY ri.item_key`,
      [userId,recipeKey]
    );
    for (const ingredient of ingredients.rows) {
      const inventoryRow = await client.query(
        "SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",
        [userId,ingredient.item_key]
      );
      ingredient.owned = inventoryRow.rows[0]?.quantity ?? 0;
    }
    if (!ingredients.rowCount) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, { content: "Esta receta todavía no tiene ingredientes configurados.", ephemeral: true });
      return;
    }
    const missing = ingredients.rows.filter(row => Number(row.owned || 0) < Number(row.quantity) * batches);
    if (missing.length) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {
        content: "No tienes materiales suficientes. Te faltan: " + missing.map(row =>
          "**" + row.name + "** (" + Math.max(0,Number(row.quantity) * batches - Number(row.owned || 0)) + ")"
        ).join(", ") + ".",
        ephemeral: true
      });
      return;
    }
    for (const ingredient of ingredients.rows) {
      await client.query(
        "UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",
        [userId,ingredient.item_key,Number(ingredient.quantity) * batches]
      );
    }
    const outputQuantity = Number(recipe.output_quantity) * batches;
    if (recipe.item_type === "tool" || recipe.item_type === "pet" || recipe.item_type === "egg") {
      const durability = Number(recipe.item_metadata?.max_durability || 0);
      for (let index=0; index<outputQuantity; index++) {
        await client.query(
          "INSERT INTO economy_item_instances (user_id,item_key,durability,max_durability,custom_data) VALUES ($1,$2,$3,$3,$4::jsonb)",
          [userId,recipe.output_item_key,durability || null,durability || null,JSON.stringify({crafted:true,recipeKey})]
        );
      }
    } else {
      await client.query(
        "INSERT INTO economy_global_inventory (user_id,item_key,quantity) VALUES ($1,$2,$3) ON CONFLICT (user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",
        [userId,recipe.output_item_key,outputQuantity]
      );
    }
    const xpGain = Number(recipe.metadata?.crafting_xp || 0) * batches;
    if (xpGain > 0) {
      await client.query(
        "UPDATE economy_profiles SET xp=xp+$2,level=GREATEST(1,FLOOR(SQRT((xp+$2)::numeric/100)::numeric)::integer+1),updated_at=NOW() WHERE user_id=$1",
        [userId,xpGain]
      );
    }
    await client.query("COMMIT");
    result = { name:recipe.name,rarity:recipe.rarity,quantity:outputQuantity,xpGain };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await recordWeeklyMissionProgress({ guildId:interaction.guildId,userId,type:"crafting",amount:batches });
  const embed = new EmbedBuilder().setColor(0x57f287).setTitle("🛠️ ¡Fabricación completada!")
    .setDescription("Has fabricado **" + result.quantity + " × " + result.name + "** (" + result.rarity + ").")
    .addFields({name:"Experiencia",value:"+" + result.xpGain + " XP",inline:true})
    .setFooter({text:"Los materiales y objetos se gestionan en tu inventario global."});
  await replyEmbed(interaction, {embeds:[embed]});
}

const RPG_TOOL_REPAIR_COSTS = {
  tool_wooden_rod: [{ item_key:"wood_pine",quantity:2 },{ item_key:"bait_worm",quantity:1 }],
  tool_wooden_pickaxe: [{ item_key:"wood_oak",quantity:2 },{ item_key:"ore_copper",quantity:1 }],
  tool_wooden_axe: [{ item_key:"wood_oak",quantity:2 },{ item_key:"ore_copper",quantity:1 }]
};

async function autocompleteUpgradeTools(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await interaction.respond([]);
    return;
  }
  const focused=String(interaction.options.getFocused() || "").trim();
  try {
    const result=await pool.query(
      `SELECT i.item_key,i.name,MIN(ii.upgrade_level)::integer AS level,COUNT(ii.instance_id)::integer AS owned
       FROM economy_item_instances ii JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.user_id=$1 AND ii.market_listing_id IS NULL AND i.item_type='tool' AND ii.upgrade_level<5
         AND ($2='' OR i.name ILIKE $3 OR i.item_key ILIKE $3)
       GROUP BY i.item_key,i.name ORDER BY MIN(ii.upgrade_level),i.name LIMIT 25`,
      [interaction.user.id,focused,"%" + focused + "%"]
    );
    await interaction.respond(result.rows.map(row=>({
      name:(row.name + " · Nivel " + row.level + "/5 · " + row.owned + " unidades").slice(0,100),
      value:row.item_key
    })));
  } catch(error) {
    console.error("[ECONOMÍA RPG] Error buscando herramientas para mejorar:",error);
    await interaction.respond([]);
  }
}

async function upgradeRpgTool(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await replyEmbed(interaction, { content: "La fabricación y mejora de herramientas RPG están desactivadas en este servidor.", ephemeral: true });
    return;
  }
  const itemKey=interaction.options.getString("herramienta",true);
  const costs={
    tool_wooden_rod:[{item_key:"wood_pine",quantity:3},{item_key:"ore_iron",quantity:1}],
    tool_wooden_pickaxe:[{item_key:"wood_oak",quantity:3},{item_key:"ore_copper",quantity:2}],
    tool_wooden_axe:[{item_key:"wood_oak",quantity:3},{item_key:"ore_copper",quantity:2}]
  }[itemKey];
  if(!costs) {
    await replyEmbed(interaction, {content:"Esta herramienta todavía no tiene materiales de mejora configurados.",ephemeral:true});
    return;
  }
  const userId=interaction.user.id;
  const client=await pool.connect();
  let upgraded;
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
    const tool=await client.query(
      `SELECT ii.instance_id,ii.upgrade_level,ii.durability,ii.max_durability,i.name
       FROM economy_item_instances ii JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.user_id=$1 AND ii.item_key=$2 AND ii.market_listing_id IS NULL AND ii.upgrade_level<5
       ORDER BY ii.upgrade_level,ii.acquired_at LIMIT 1 FOR UPDATE OF ii`,
      [userId,itemKey]
    );
    if(!tool.rowCount) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"No tienes una herramienta mejorable de ese tipo o ya alcanzó el nivel máximo 5.",ephemeral:true});
      return;
    }
    const currentLevel=Number(tool.rows[0].upgrade_level);
    const multiplier=currentLevel+1;
    const missing=[];
    for(const cost of costs) {
      const owned=await client.query(
        "SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",
        [userId,cost.item_key]
      );
      const quantity=Number(owned.rows[0]?.quantity || 0);
      const required=cost.quantity*multiplier;
      if(quantity<required) {
        const item=await client.query("SELECT name FROM economy_items WHERE item_key=$1",[cost.item_key]);
        missing.push((item.rows[0]?.name || cost.item_key)+" ("+(required-quantity)+")");
      }
    }
    if(missing.length) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Te faltan materiales para esta mejora: **"+missing.join("**, **")+"**.",ephemeral:true});
      return;
    }
    for(const cost of costs) {
      await client.query(
        "UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",
        [userId,cost.item_key,cost.quantity*multiplier]
      );
    }
    const nextLevel=currentLevel+1;
    const updated=await client.query(
      `UPDATE economy_item_instances
       SET upgrade_level=$2,
           max_durability=COALESCE(max_durability,30)+5,
           durability=LEAST(COALESCE(max_durability,30)+5,COALESCE(durability,max_durability,30)+5)
       WHERE instance_id=$1 AND market_listing_id IS NULL
       RETURNING durability,max_durability`,
      [tool.rows[0].instance_id,nextLevel]
    );
    await client.query("COMMIT");
    upgraded={name:tool.rows[0].name,level:nextLevel,durability:Number(updated.rows[0].durability),max:Number(updated.rows[0].max_durability)};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { client.release(); }
  const rarity=["Común","Poco común","Rara","Épica","Legendaria","Legendaria"][upgraded.level];
  await replyEmbed(interaction, {
    embeds:[new EmbedBuilder().setColor(0x9b59b6).setTitle("⚒️ ¡Herramienta mejorada!")
      .setDescription("**"+upgraded.name+"** ha alcanzado el nivel **"+upgraded.level+"/5**.\nRareza: **"+rarity+"**\nDurabilidad: **"+upgraded.durability+"/"+upgraded.max+"**.")
      .setFooter({text:"Cada mejora aumenta la durabilidad máxima en 5 y su coste en materiales."})]
  });
}

async function autocompleteRepairTools(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await interaction.respond([]);
    return;
  }
  const focused = String(interaction.options.getFocused() || "").trim();
  try {
    const result = await pool.query(
      `SELECT i.item_key,i.name,COUNT(ii.instance_id)::integer AS owned,
              MIN(ii.durability) AS lowest_durability
       FROM economy_item_instances ii
       JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.user_id=$1 AND ii.market_listing_id IS NULL AND i.item_type='tool'
         AND ii.max_durability IS NOT NULL AND ii.durability IS NOT NULL
         AND ii.durability<ii.max_durability
         AND ($2='' OR i.name ILIKE $3 OR i.item_key ILIKE $3)
       GROUP BY i.item_key,i.name
       ORDER BY MIN(ii.durability),i.name LIMIT 25`,
      [interaction.user.id,focused,"%" + focused + "%"]
    );
    await interaction.respond(result.rows.map(row => ({
      name:(row.name + " · " + row.lowest_durability + " de durabilidad · " + row.owned + " unidades").slice(0,100),
      value:row.item_key
    })));
  } catch (error) {
    console.error("[ECONOMÍA RPG] Error buscando herramientas para reparar:",error);
    await interaction.respond([]);
  }
}

async function repairRpgTool(interaction) {
  if (!(await isRpgCraftingEnabled(interaction.guildId))) {
    await replyEmbed(interaction, { content: "La fabricación y reparación de herramientas RPG están desactivadas en este servidor.", ephemeral: true });
    return;
  }
  const itemKey=interaction.options.getString("herramienta",true);
  const costs=RPG_TOOL_REPAIR_COSTS[itemKey];
  if (!costs) {
    await replyEmbed(interaction, {content:"Esa herramienta todavía no tiene un sistema de reparación configurado.",ephemeral:true});
    return;
  }
  const userId=interaction.user.id;
  const client=await pool.connect();
  let repaired;
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING",[userId]);
    const tool=await client.query(
      `SELECT ii.instance_id,ii.durability,ii.max_durability,i.name
       FROM economy_item_instances ii JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.user_id=$1 AND ii.item_key=$2 AND ii.market_listing_id IS NULL
         AND ii.durability IS NOT NULL AND ii.max_durability IS NOT NULL
         AND ii.durability<ii.max_durability
       ORDER BY ii.durability ASC,ii.acquired_at
       LIMIT 1 FOR UPDATE OF ii`,
      [userId,itemKey]
    );
    if (!tool.rowCount) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"No tienes ninguna herramienta de ese tipo que necesite reparación.",ephemeral:true});
      return;
    }
    const missing=[];
    for (const cost of costs) {
      const owned=await client.query(
        "SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",
        [userId,cost.item_key]
      );
      const quantity=Number(owned.rows[0]?.quantity || 0);
      if (quantity<cost.quantity) {
        const item=await client.query("SELECT name FROM economy_items WHERE item_key=$1",[cost.item_key]);
        missing.push((item.rows[0]?.name || cost.item_key) + " (" + (cost.quantity-quantity) + ")");
      }
    }
    if (missing.length) {
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Te faltan materiales para reparar: **" + missing.join("**, **") + "**.",ephemeral:true});
      return;
    }
    for (const cost of costs) {
      await client.query(
        "UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",
        [userId,cost.item_key,cost.quantity]
      );
    }
    const update=await client.query(
      "UPDATE economy_item_instances SET durability=max_durability WHERE instance_id=$1 AND market_listing_id IS NULL RETURNING durability,max_durability",
      [tool.rows[0].instance_id]
    );
    await client.query("COMMIT");
    repaired={name:tool.rows[0].name,before:Number(tool.rows[0].durability),after:Number(update.rows[0].durability),max:Number(update.rows[0].max_durability)};
  } catch (error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {
    client.release();
  }
  await replyEmbed(interaction, {
    embeds:[new EmbedBuilder().setColor(0x57f287).setTitle("🔧 Herramienta reparada")
      .setDescription("Has reparado **" + repaired.name + "**. Su durabilidad ha pasado de **" + repaired.before + "/" + repaired.max + "** a **" + repaired.after + "/" + repaired.max + "**.")
      .setFooter({text:"La reparación consume materiales de tu inventario global."})]
  });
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
    await replyEmbed(interaction, { embeds: [embed], ephemeral: true });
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
    await replyEmbed(interaction, { embeds: [embed], ephemeral: true });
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
      [activity.type, focused, '%' + focused + '%']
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
    if (interaction.commandName === "craft") await autocompleteRpgRecipes(interaction);
    else if (interaction.commandName === "repair") await autocompleteRepairTools(interaction);
    else if (interaction.commandName === "upgrade") await autocompleteUpgradeTools(interaction);
    else await autocompleteRpgZones(interaction);
    return;
  }
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (interaction.commandName === "recipes") {
    try { await showRpgRecipes(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error mostrando recetas:", error);
      await replyEmbed(interaction, { content: "No se pudo consultar el recetario.", ephemeral: true }).catch(() => {});
    }
    return;
  }
  if (interaction.commandName === "craft") {
    try { await craftRpgItem(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error fabricando objeto:", error);
      await replyEmbed(interaction, { content: "No se pudo completar la fabricación. Inténtalo de nuevo más tarde.", ephemeral: true }).catch(() => {});
    }
    return;
  }
  if (interaction.commandName === "repair") {
    try { await repairRpgTool(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error reparando herramienta:",error);
      await replyEmbed(interaction, {content:"No se pudo reparar la herramienta. Inténtalo de nuevo más tarde.",ephemeral:true}).catch(()=>{});
    }
    return;
  }
  if (interaction.commandName === "upgrade") {
    try { await upgradeRpgTool(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error mejorando herramienta:",error);
      await replyEmbed(interaction, {content:"No se pudo mejorar la herramienta. Inténtalo de nuevo más tarde.",ephemeral:true}).catch(()=>{});
    }
    return;
  }
  if (interaction.commandName === "energy") {
    try { await showRpgEnergy(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error mostrando energía:", error);
      await replyEmbed(interaction, { content: "No se pudo consultar tu energía RPG.", ephemeral: true }).catch(() => {});
    }
    return;
  }
  if (interaction.commandName === "zones") {
    try { await showRpgZones(interaction); }
    catch (error) {
      console.error("[ECONOMÍA RPG] Error mostrando zonas:", error);
      await replyEmbed(interaction, { content: "No se pudieron consultar las zonas RPG.", ephemeral: true }).catch(() => {});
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
    if (interaction.replied || interaction.deferred) await followUpEmbed(interaction, { content: message,ephemeral: true }).catch(() => {});
    else await replyEmbed(interaction, { content: message,ephemeral: true }).catch(() => {});
  }
}

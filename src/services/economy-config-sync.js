import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { syncEconomyRoleSalaries } from "./economy-salaries.js";

let syncInProgress = false;

function getEconomyConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/economy-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncEconomyConfigurations(discordClient = null) {
  const url = getEconomyConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("Lista de configuraciones de Economía no válida.");
    if (payload.rpg_zones !== undefined && payload.rpg_zones !== null) {
      if (!Array.isArray(payload.rpg_zones) || payload.rpg_zones.length > 200) throw new Error("Catálogo global de zonas RPG no válido.");
      const zoneKeys = new Set();
      for (const zone of payload.rpg_zones) {
        if (!zone || !/^[a-z0-9_]{2,80}$/.test(zone.location_key || "") || zoneKeys.has(zone.location_key) ||
            typeof zone.name !== "string" || !zone.name.trim() || zone.name.length > 120 ||
            typeof zone.description !== "string" || zone.description.length > 500 ||
            !["fishing","mining","exploration","woodcutting","hunting"].includes(zone.activity_type) ||
            !Number.isSafeInteger(zone.required_level) || zone.required_level < 1 || zone.required_level > 10000 ||
            !Number.isSafeInteger(zone.energy_cost) || zone.energy_cost < 0 || zone.energy_cost > 1000 ||
            !Number.isSafeInteger(zone.cooldown_seconds) || zone.cooldown_seconds < 0 || zone.cooldown_seconds > 86400 ||
            typeof zone.active !== "boolean" ||
            typeof zone.prerequisite_location_key !== "string" || zone.prerequisite_location_key.length > 80 ||
            typeof zone.required_tool_key !== "string" || zone.required_tool_key.length > 80) {
          throw new Error("Definición de zona RPG inválida.");
        }
        zoneKeys.add(zone.location_key);
      }
      for (const zone of payload.rpg_zones) {
        if (zone.prerequisite_location_key && !zoneKeys.has(zone.prerequisite_location_key)) throw new Error("Una zona RPG requiere una zona inexistente.");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const zone of payload.rpg_zones) {
          const metadata = {
            ...(zone.prerequisite_location_key ? { requires_location_key: zone.prerequisite_location_key } : {}),
            ...(zone.required_tool_key ? { required_tool_key: zone.required_tool_key } : {})
          };
          await client.query(
            `INSERT INTO economy_locations
             (location_key,name,description,activity_type,required_level,energy_cost,cooldown_seconds,active,metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
             ON CONFLICT (location_key) DO UPDATE SET
               name=EXCLUDED.name, description=EXCLUDED.description, activity_type=EXCLUDED.activity_type,
               required_level=EXCLUDED.required_level, energy_cost=EXCLUDED.energy_cost,
               cooldown_seconds=EXCLUDED.cooldown_seconds, active=EXCLUDED.active,
               metadata=(economy_locations.metadata - 'requires_location_key' - 'required_tool_key') || EXCLUDED.metadata`,
            [zone.location_key,zone.name.trim(),zone.description,zone.activity_type,zone.required_level,zone.energy_cost,zone.cooldown_seconds,zone.active,JSON.stringify(metadata)]
          );
        }
        await client.query("UPDATE economy_locations SET active=FALSE WHERE NOT (location_key = ANY($1::varchar[]))", [payload.rpg_zones.map(zone=>zone.location_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_items !== undefined && payload.rpg_items !== null) {
      if (!Array.isArray(payload.rpg_items) || payload.rpg_items.length > 500) throw new Error("Catálogo global de objetos RPG no válido.");
      const itemKeys = new Set();
      const itemTypes = ["material","fish","ore","wood","tool","bait","consumable","egg","pet","recipe","treasure","furniture","collectible","other"];
      const rarities = ["common","uncommon","rare","epic","legendary","mythic"];
      for (const item of payload.rpg_items) {
        if (!item || !/^[a-z0-9_]{2,80}$/.test(item.item_key || "") || itemKeys.has(item.item_key) ||
            typeof item.name !== "string" || !item.name.trim() || item.name.length > 120 ||
            typeof item.description !== "string" || item.description.length > 500 ||
            !itemTypes.includes(item.item_type) || !rarities.includes(item.rarity) ||
            typeof item.stackable !== "boolean" || !Number.isSafeInteger(item.max_stack) || item.max_stack < 1 || item.max_stack > 1000000 ||
            !Number.isSafeInteger(item.base_value) || item.base_value < 0 || item.base_value > 1000000000 ||
            typeof item.sellable !== "boolean" || typeof item.tradable !== "boolean" || typeof item.active !== "boolean" ||
            (!item.stackable && item.max_stack !== 1) ||
            (item.metadata !== undefined && (!item.metadata || typeof item.metadata !== "object" || Array.isArray(item.metadata))) ||
            (item.item_type === "tool" && (!Number.isSafeInteger(item.metadata?.max_durability) || item.metadata.max_durability < 1 || item.metadata.max_durability > 10000 || !["fishing","mining","woodcutting"].includes(item.metadata?.tool_category)))) {
          throw new Error("Definición de objeto RPG inválida.");
        }
        itemKeys.add(item.item_key);
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const item of payload.rpg_items) {
          await client.query(
            `INSERT INTO economy_items
             (item_key,name,description,item_type,rarity,stackable,max_stack,base_value,sellable,tradable,metadata,active,updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,NOW())
             ON CONFLICT (item_key) DO UPDATE SET
               name=EXCLUDED.name,description=EXCLUDED.description,item_type=EXCLUDED.item_type,
               rarity=EXCLUDED.rarity,stackable=EXCLUDED.stackable,max_stack=EXCLUDED.max_stack,
               base_value=EXCLUDED.base_value,sellable=EXCLUDED.sellable,tradable=EXCLUDED.tradable,
               metadata=EXCLUDED.metadata,active=EXCLUDED.active,updated_at=NOW()`,
            [item.item_key,item.name.trim(),item.description,item.item_type,item.rarity,item.stackable,item.max_stack,item.base_value,item.sellable,item.tradable,JSON.stringify(item.metadata || {}),item.active]
          );
        }
        await client.query("UPDATE economy_items SET active=FALSE,updated_at=NOW() WHERE metadata->>'guildShopCategory' IS NULL AND NOT (item_key = ANY($1::varchar[]))", [payload.rpg_items.map(item=>item.item_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_recipes !== undefined && payload.rpg_recipes !== null) {
      if (!Array.isArray(payload.rpg_recipes) || payload.rpg_recipes.length > 500) throw new Error("Catálogo global de recetas RPG no válido.");
      const recipeKeys = new Set();
      for (const recipe of payload.rpg_recipes) {
        if (!recipe || !/^[a-z0-9_]{2,80}$/.test(recipe.recipe_key || "") || recipeKeys.has(recipe.recipe_key) ||
            !/^[a-z0-9_]{2,80}$/.test(recipe.output_item_key || "") ||
            !Number.isSafeInteger(recipe.output_quantity) || recipe.output_quantity < 1 || recipe.output_quantity > 1000000 ||
            !Number.isSafeInteger(recipe.required_level) || recipe.required_level < 1 || recipe.required_level > 10000 ||
            !Number.isSafeInteger(recipe.duration_seconds) || recipe.duration_seconds < 0 || recipe.duration_seconds > 86400 ||
            !Number.isSafeInteger(recipe.crafting_xp) || recipe.crafting_xp < 0 || recipe.crafting_xp > 1000000 ||
            typeof recipe.active !== "boolean" || !Array.isArray(recipe.ingredients) || recipe.ingredients.length < 1 || recipe.ingredients.length > 30) {
          throw new Error("Definición de receta RPG inválida.");
        }
        recipeKeys.add(recipe.recipe_key);
        const ingredientKeys = new Set();
        for (const ingredient of recipe.ingredients) {
          if (!ingredient || !/^[a-z0-9_]{2,80}$/.test(ingredient.item_key || "") || ingredientKeys.has(ingredient.item_key) ||
              !Number.isSafeInteger(ingredient.quantity) || ingredient.quantity < 1 || ingredient.quantity > 1000000) {
            throw new Error("Ingrediente de receta RPG inválido.");
          }
          ingredientKeys.add(ingredient.item_key);
        }
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const recipe of payload.rpg_recipes) {
          const itemKeys = [recipe.output_item_key, ...recipe.ingredients.map(item => item.item_key)];
          const foundItems = await client.query(
            "SELECT item_key,item_type FROM economy_items WHERE item_key = ANY($1::varchar[]) AND active=TRUE",
            [itemKeys]
          );
          if (foundItems.rowCount !== new Set(itemKeys).size) throw new Error("Una receta RPG utiliza objetos inexistentes o inactivos: " + recipe.recipe_key);
          const output = foundItems.rows.find(item => item.item_key === recipe.output_item_key);
          if (!output || ["egg","pet"].includes(output.item_type)) throw new Error("El resultado de la receta no es compatible con fabricación: " + recipe.recipe_key);
          if (recipe.output_quantity > (output.item_type === "tool" ? 10 : 1000)) throw new Error("La cantidad de resultado supera el límite seguro de la receta: " + recipe.recipe_key);
          await client.query(
            `INSERT INTO economy_recipes
             (recipe_key,output_item_key,output_quantity,required_level,duration_seconds,active,metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
             ON CONFLICT (recipe_key) DO UPDATE SET
               output_item_key=EXCLUDED.output_item_key,output_quantity=EXCLUDED.output_quantity,
               required_level=EXCLUDED.required_level,duration_seconds=EXCLUDED.duration_seconds,
               active=EXCLUDED.active,metadata=EXCLUDED.metadata`,
            [recipe.recipe_key,recipe.output_item_key,recipe.output_quantity,recipe.required_level,recipe.duration_seconds,recipe.active,JSON.stringify({crafting_xp:recipe.crafting_xp})]
          );
          await client.query("DELETE FROM economy_recipe_ingredients WHERE recipe_key=$1", [recipe.recipe_key]);
          for (const ingredient of recipe.ingredients) {
            await client.query(
              "INSERT INTO economy_recipe_ingredients (recipe_key,item_key,quantity) VALUES ($1,$2,$3)",
              [recipe.recipe_key,ingredient.item_key,ingredient.quantity]
            );
          }
        }
        await client.query("UPDATE economy_recipes SET active=FALSE WHERE NOT (recipe_key = ANY($1::varchar[]))", [payload.rpg_recipes.map(recipe=>recipe.recipe_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_pets !== undefined && payload.rpg_pets !== null) {
      if (!Array.isArray(payload.rpg_pets) || payload.rpg_pets.length < 1 || payload.rpg_pets.length > 200) throw new Error("Catálogo global de mascotas RPG no válido.");
      const speciesKeys = new Set();
      let activeWeight = 0;
      for (const pet of payload.rpg_pets) {
        if (!pet || !/^[a-z0-9_]{2,80}$/.test(pet.species_key || "") || speciesKeys.has(pet.species_key) ||
            typeof pet.name !== "string" || !pet.name.trim() || pet.name.length > 120 ||
            !["common","uncommon","rare","epic","legendary","mythic"].includes(pet.rarity) ||
            !Number.isSafeInteger(pet.weight) || pet.weight < 0 || pet.weight > 1000000 ||
            !Number.isSafeInteger(pet.hatch_seconds) || pet.hatch_seconds < 0 || pet.hatch_seconds > 2592000 ||
            typeof pet.emoji !== "string" || !pet.emoji.trim() || pet.emoji.length > 12 || typeof pet.active !== "boolean") {
          throw new Error("Definición de especie de mascota RPG inválida.");
        }
        speciesKeys.add(pet.species_key);
        if (pet.active) activeWeight += pet.weight;
      }
      if (activeWeight < 1) throw new Error("Debe existir una especie activa con peso mayor que cero.");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const pet of payload.rpg_pets) {
          await client.query(
            `INSERT INTO economy_pet_species(species_key,name,rarity,hatch_seconds,metadata,active)
             VALUES($1,$2,$3,$4,$5::jsonb,$6)
             ON CONFLICT(species_key) DO UPDATE SET
               name=EXCLUDED.name,rarity=EXCLUDED.rarity,hatch_seconds=EXCLUDED.hatch_seconds,
               metadata=EXCLUDED.metadata,active=EXCLUDED.active`,
            [pet.species_key,pet.name.trim(),pet.rarity,pet.hatch_seconds,JSON.stringify({weight:pet.weight,emoji:pet.emoji}),pet.active]
          );
        }
        await client.query("UPDATE economy_pet_species SET active=FALSE WHERE NOT (species_key = ANY($1::varchar[]))", [payload.rpg_pets.map(pet=>pet.species_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_pet_settings !== undefined && payload.rpg_pet_settings !== null) {
      const s = payload.rpg_pet_settings;
      const ranges = {
        egg_price:[1,1000000000], food_price:[1,1000000000], xp_per_level:[1,1000000],
        care_hunger_reduction:[1,100], care_happiness_gain:[1,100],
        training_xp:[1,1000000], training_cooldown_seconds:[60,604800],
        training_happiness_cost:[0,100], training_hunger_gain:[0,100],
        adventure_min_reward:[0,100000000], adventure_max_reward:[0,100000000],
        adventure_xp:[0,1000000], adventure_cooldown_seconds:[60,604800],
        adventure_hunger_cost:[0,100], adventure_happiness_gain:[0,100],
        adventure_max_hunger:[0,100], adventure_min_happiness:[0,100]
      };
      for (const [key,[min,max]] of Object.entries(ranges)) {
        if (!Number.isSafeInteger(s?.[key]) || s[key] < min || s[key] > max) throw new Error("Ajuste de mascotas RPG inválido: " + key);
      }
      if (s.adventure_min_reward > s.adventure_max_reward) throw new Error("El mínimo de recompensa de aventuras supera el máximo.");
      await pool.query(
        "INSERT INTO economy_pet_settings(settings_key,settings,updated_at) VALUES('global',$1::jsonb,NOW()) ON CONFLICT(settings_key) DO UPDATE SET settings=EXCLUDED.settings,updated_at=NOW()",
        [JSON.stringify(s)]
      );
    }
    if (payload.rpg_professions !== undefined && payload.rpg_professions !== null) {
      if (!Array.isArray(payload.rpg_professions) || payload.rpg_professions.length < 1 || payload.rpg_professions.length > 200) throw new Error("Catálogo global de profesiones RPG no válido.");
      const keys = new Set();
      for (const profession of payload.rpg_professions) {
        if (!profession || !/^[a-z0-9_]{2,80}$/.test(profession.profession_key || "") || keys.has(profession.profession_key) ||
            typeof profession.name !== "string" || !profession.name.trim() || profession.name.length > 120 ||
            typeof profession.description !== "string" || profession.description.length > 500 ||
            typeof profession.emoji !== "string" || !profession.emoji.trim() || profession.emoji.length > 12 ||
            typeof profession.active !== "boolean" ||
            !Number.isSafeInteger(profession.required_level) || profession.required_level < 1 || profession.required_level > 10000 ||
            !Number.isSafeInteger(profession.max_level) || profession.max_level < profession.required_level || profession.max_level > 10000 ||
            !Number.isSafeInteger(profession.base_reward) || profession.base_reward < 0 || profession.base_reward > 100000000 ||
            !Number.isSafeInteger(profession.xp_per_shift) || profession.xp_per_shift < 0 || profession.xp_per_shift > 1000000 ||
            !Number.isSafeInteger(profession.cooldown_seconds) || profession.cooldown_seconds < 0 || profession.cooldown_seconds > 604800 ||
            !Number.isSafeInteger(profession.shift_duration_minutes) || profession.shift_duration_minutes < 1 || profession.shift_duration_minutes > 1440 ||
            !Number.isSafeInteger(profession.streak_bonus_percent) || profession.streak_bonus_percent < 0 || profession.streak_bonus_percent > 100 ||
            !Number.isSafeInteger(profession.promotion_every_levels) || profession.promotion_every_levels < 1 || profession.promotion_every_levels > 10000 ||
            !["precision","memory","math"].includes(profession.minigame_type) ||
            !Number.isSafeInteger(profession.difficulty) || profession.difficulty < 1 || profession.difficulty > 3 ||
            !Array.isArray(profession.tasks) || profession.tasks.length < 1 || profession.tasks.length > 20 ||
            profession.tasks.some(task => typeof task !== "string" || !task.trim() || task.length > 180)) {
          throw new Error("Definición de profesión RPG inválida.");
        }
        keys.add(profession.profession_key);
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const profession of payload.rpg_professions) {
          const metadata = {
            emoji: profession.emoji,
            required_level: profession.required_level,
            base_reward: profession.base_reward,
            xp_per_shift: profession.xp_per_shift,
            cooldown_seconds: profession.cooldown_seconds,
            shift_duration_minutes: profession.shift_duration_minutes,
            streak_bonus_percent: profession.streak_bonus_percent,
            promotion_every_levels: profession.promotion_every_levels,
            minigame_type: profession.minigame_type,
            difficulty: profession.difficulty,
            tasks: profession.tasks
          };
          await client.query(
            `INSERT INTO economy_professions (profession_key,name,description,max_level,active,metadata)
             VALUES ($1,$2,$3,$4,$5,$6::jsonb)
             ON CONFLICT (profession_key) DO UPDATE SET
               name=EXCLUDED.name,description=EXCLUDED.description,max_level=EXCLUDED.max_level,
               active=EXCLUDED.active,metadata=EXCLUDED.metadata`,
            [profession.profession_key,profession.name.trim(),profession.description,profession.max_level,profession.active,JSON.stringify(metadata)]
          );
        }
        await client.query("UPDATE economy_professions SET active=FALSE WHERE NOT (profession_key = ANY($1::varchar[]))", [payload.rpg_professions.map(profession=>profession.profession_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_missions !== undefined && payload.rpg_missions !== null) {
      if (!Array.isArray(payload.rpg_missions) || payload.rpg_missions.length > 500) throw new Error("Catálogo global de misiones RPG no válido.");
      const keys = new Set();
      const objectives = ["fishing","mining","exploration","woodcutting","hunting","crafting","pet_adventure","profession_work","trading","club_contribution","golem_collect","messages","daily","xp_earned","level_up","voice_minutes","invite_valid","bump","vote"];
      for (const mission of payload.rpg_missions) {
        if (!mission || !/^[a-z0-9_]{2,100}$/.test(mission.mission_key || "") || keys.has(mission.mission_key) ||
            typeof mission.title !== "string" || !mission.title.trim() || mission.title.length > 160 ||
            typeof mission.description !== "string" || !mission.description.trim() || mission.description.length > 500 ||
            !["daily","weekly","event","story","achievement"].includes(mission.mission_type) || !objectives.includes(mission.objective_type) ||
            !Number.isSafeInteger(mission.target) || mission.target < 1 || mission.target > 1000000000 ||
            !Number.isSafeInteger(mission.reward_coins) || mission.reward_coins < 0 || mission.reward_coins > 1000000000 ||
            !Number.isSafeInteger(mission.reward_xp) || mission.reward_xp < 0 || mission.reward_xp > 1000000000 ||
            typeof mission.active !== "boolean" || (mission.metadata !== undefined && (!mission.metadata || typeof mission.metadata !== "object" || Array.isArray(mission.metadata))) || !Array.isArray(mission.reward_items) || mission.reward_items.length > 20) {
          throw new Error("Definición de misión RPG inválida.");
        }
        keys.add(mission.mission_key);
        const rewardKeys = new Set();
        for (const reward of mission.reward_items) {
          if (!reward || !/^[a-z0-9_]{2,80}$/.test(reward.item_key || "") || rewardKeys.has(reward.item_key) ||
              !Number.isSafeInteger(reward.quantity) || reward.quantity < 1 || reward.quantity > 1000000) {
            throw new Error("Recompensa de objeto de misión RPG inválida.");
          }
          rewardKeys.add(reward.item_key);
        }
        if (mission.mission_type === "event") {
          const start = Date.parse(mission.starts_at || ""), end = Date.parse(mission.ends_at || "");
          if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error("Fechas de evento RPG inválidas.");
        }
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const itemKeys = [...new Set(payload.rpg_missions.flatMap(m => m.reward_items.map(r => r.item_key)))];
        if (itemKeys.length) {
          const available = await client.query("SELECT item_key FROM economy_items WHERE active=TRUE AND item_key=ANY($1::varchar[])", [itemKeys]);
          const availableKeys = new Set(available.rows.map(row => row.item_key));
          if (itemKeys.some(key => !availableKeys.has(key))) throw new Error("Una misión RPG recompensa un objeto inexistente o inactivo.");
        }
        for (const mission of payload.rpg_missions) {
          await client.query(
            `INSERT INTO economy_missions
             (mission_key,title,description,mission_type,objective_type,target,reward_coins,reward_xp,reward_items,starts_at,ends_at,active,metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13::jsonb)
             ON CONFLICT (mission_key) DO UPDATE SET
               title=EXCLUDED.title,description=EXCLUDED.description,mission_type=EXCLUDED.mission_type,
               objective_type=EXCLUDED.objective_type,target=EXCLUDED.target,reward_coins=EXCLUDED.reward_coins,
               reward_xp=EXCLUDED.reward_xp,reward_items=EXCLUDED.reward_items,starts_at=EXCLUDED.starts_at,
               ends_at=EXCLUDED.ends_at,active=EXCLUDED.active,metadata=EXCLUDED.metadata`,
            [mission.mission_key,mission.title.trim(),mission.description,mission.mission_type,mission.objective_type,
             mission.target,mission.reward_coins,mission.reward_xp,JSON.stringify(mission.reward_items),
             mission.starts_at || null,mission.ends_at || null,mission.active,JSON.stringify({source:"nexus_control"})]
          );
        }
        await client.query("UPDATE economy_missions SET active=FALSE WHERE NOT (mission_key = ANY($1::varchar[]))", [payload.rpg_missions.map(m => m.mission_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_races !== undefined && payload.rpg_races !== null) {
      if (!Array.isArray(payload.rpg_races) || payload.rpg_races.length > 200) throw new Error("Catálogo global de carreras RPG no válido.");
      const raceKeys = new Set();
      for (const race of payload.rpg_races) {
        if (!race || !/^[a-z0-9_]{2,80}$/.test(race.race_key || "") || raceKeys.has(race.race_key) ||
            typeof race.name !== "string" || !race.name.trim() || race.name.length > 120 ||
            typeof race.description !== "string" || race.description.length > 500 ||
            !Number.isSafeInteger(race.required_level) || race.required_level < 1 || race.required_level > 10000 ||
            !Number.isSafeInteger(race.energy_cost) || race.energy_cost < 0 || race.energy_cost > 1000 ||
            !Number.isSafeInteger(race.cooldown_seconds) || race.cooldown_seconds < 0 || race.cooldown_seconds > 604800 ||
            !Number.isSafeInteger(race.entry_fee) || race.entry_fee < 0 || race.entry_fee > 1000000000 ||
            !Number.isSafeInteger(race.reward_coins) || race.reward_coins < 0 || race.reward_coins > 1000000000 ||
            !Number.isSafeInteger(race.reward_xp) || race.reward_xp < 0 || race.reward_xp > 1000000000 ||
            !Number.isSafeInteger(race.pet_bonus_percent) || race.pet_bonus_percent < 0 || race.pet_bonus_percent > 100 ||
            typeof race.active !== "boolean" || !Array.isArray(race.reward_items) || race.reward_items.length > 20)
          throw new Error("Definición de carrera RPG inválida.");
        raceKeys.add(race.race_key);
        const rewards = new Set();
        for (const reward of race.reward_items) {
          if (!reward || !/^[a-z0-9_]{2,80}$/.test(reward.item_key || "") || rewards.has(reward.item_key) ||
              !Number.isSafeInteger(reward.quantity) || reward.quantity < 1 || reward.quantity > 1000000)
            throw new Error("Premio de carrera RPG inválido.");
          rewards.add(reward.item_key);
        }
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const rewardKeys = [...new Set(payload.rpg_races.flatMap(r => r.reward_items.map(x => x.item_key)))];
        if (rewardKeys.length) {
          const found = await client.query("SELECT item_key FROM economy_items WHERE active=TRUE AND stackable=TRUE AND item_key=ANY($1::varchar[])",[rewardKeys]);
          const available = new Set(found.rows.map(x=>x.item_key));
          if (rewardKeys.some(key=>!available.has(key))) throw new Error("Una carrera recompensa un objeto inexistente o inactivo.");
        }
        for (const race of payload.rpg_races) {
          await client.query(
            `INSERT INTO economy_races (race_key,name,description,required_level,energy_cost,cooldown_seconds,entry_fee,reward_coins,reward_xp,reward_items,pet_bonus_percent,active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
             ON CONFLICT (race_key) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,required_level=EXCLUDED.required_level,
             energy_cost=EXCLUDED.energy_cost,cooldown_seconds=EXCLUDED.cooldown_seconds,entry_fee=EXCLUDED.entry_fee,
             reward_coins=EXCLUDED.reward_coins,reward_xp=EXCLUDED.reward_xp,reward_items=EXCLUDED.reward_items,
             pet_bonus_percent=EXCLUDED.pet_bonus_percent,active=EXCLUDED.active,updated_at=NOW()`,
            [race.race_key,race.name.trim(),race.description,race.required_level,race.energy_cost,race.cooldown_seconds,race.entry_fee,race.reward_coins,race.reward_xp,JSON.stringify(race.reward_items),race.pet_bonus_percent,race.active]
          );
        }
        await client.query("UPDATE economy_races SET active=FALSE,updated_at=NOW() WHERE NOT (race_key=ANY($1::varchar[]))",[payload.rpg_races.map(r=>r.race_key)]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(()=>{});
        throw error;
      } finally { client.release(); }
    }
    if (payload.rpg_bosses !== undefined && payload.rpg_bosses !== null) {
      if (!Array.isArray(payload.rpg_bosses) || payload.rpg_bosses.length > 200) throw new Error("Catálogo global de jefes RPG no válido.");
      const bossKeys = new Set();
      for (const boss of payload.rpg_bosses) {
        if (!boss || !/^[a-z0-9_]{2,80}$/.test(boss.boss_key || "") || bossKeys.has(boss.boss_key) ||
            typeof boss.name !== "string" || !boss.name.trim() || boss.name.length > 120 ||
            typeof boss.description !== "string" || boss.description.length > 500 ||
            !Number.isSafeInteger(boss.required_level) || boss.required_level < 1 || boss.required_level > 10000 ||
            !Number.isSafeInteger(boss.max_hp) || boss.max_hp < 1 || boss.max_hp > 10000000 ||
            !Number.isSafeInteger(boss.attack_min) || boss.attack_min < 0 || boss.attack_min > 1000000 ||
            !Number.isSafeInteger(boss.attack_max) || boss.attack_max < boss.attack_min || boss.attack_max > 1000000 ||
            !Number.isSafeInteger(boss.energy_cost) || boss.energy_cost < 0 || boss.energy_cost > 1000 ||
            !Number.isSafeInteger(boss.cooldown_seconds) || boss.cooldown_seconds < 0 || boss.cooldown_seconds > 604800 ||
            !Number.isSafeInteger(boss.reward_coins) || boss.reward_coins < 0 || boss.reward_coins > 1000000000 ||
            !Number.isSafeInteger(boss.reward_xp) || boss.reward_xp < 0 || boss.reward_xp > 1000000000 ||
            typeof boss.active !== "boolean" || !Array.isArray(boss.reward_items) || boss.reward_items.length > 20) {
          throw new Error("Definición de jefe RPG inválida.");
        }
        bossKeys.add(boss.boss_key);
        const rewards = new Set();
        for (const reward of boss.reward_items) {
          if (!reward || !/^[a-z0-9_]{2,80}$/.test(reward.item_key || "") || rewards.has(reward.item_key) ||
              !Number.isSafeInteger(reward.quantity) || reward.quantity < 1 || reward.quantity > 1000000) {
            throw new Error("Botín de jefe RPG inválido.");
          }
          rewards.add(reward.item_key);
        }
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const rewardKeys = [...new Set(payload.rpg_bosses.flatMap(b => b.reward_items.map(r => r.item_key)))];
        if (rewardKeys.length) {
          const available = await client.query("SELECT item_key FROM economy_items WHERE active=TRUE AND stackable=TRUE AND item_key=ANY($1::varchar[])",[rewardKeys]);
          const availableKeys = new Set(available.rows.map(row=>row.item_key));
          if (rewardKeys.some(key=>!availableKeys.has(key))) throw new Error("Un jefe RPG recompensa un objeto inexistente o inactivo.");
        }
        for (const boss of payload.rpg_bosses) {
          await client.query("INSERT INTO economy_bosses (boss_key,name,description,required_level,max_hp,attack_min,attack_max,energy_cost,cooldown_seconds,reward_coins,reward_xp,reward_items,active,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,NOW()) ON CONFLICT (boss_key) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,required_level=EXCLUDED.required_level,max_hp=EXCLUDED.max_hp,attack_min=EXCLUDED.attack_min,attack_max=EXCLUDED.attack_max,energy_cost=EXCLUDED.energy_cost,cooldown_seconds=EXCLUDED.cooldown_seconds,reward_coins=EXCLUDED.reward_coins,reward_xp=EXCLUDED.reward_xp,reward_items=EXCLUDED.reward_items,active=EXCLUDED.active,updated_at=NOW()",
            [boss.boss_key,boss.name.trim(),boss.description,boss.required_level,boss.max_hp,boss.attack_min,boss.attack_max,boss.energy_cost,boss.cooldown_seconds,boss.reward_coins,boss.reward_xp,JSON.stringify(boss.reward_items),boss.active]
          );
        }
        await client.query("UPDATE economy_bosses SET active=FALSE,updated_at=NOW() WHERE NOT (boss_key = ANY($1::varchar[]))",[payload.rpg_bosses.map(b=>b.boss_key)]);
        await client.query("COMMIT");
      } catch(error) {
        await client.query("ROLLBACK").catch(()=>{});
        throw error;
      } finally { client.release(); }
    }
    let applied = 0, skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !Array.isArray(entry?.items)) { skipped++; continue; }
      if (discordClient && !discordClient.guilds.cache.has(entry.guildId)) { skipped++; continue; }
      const robbery = entry.robbery || { success_chance_percent: 50, cooldown_minutes: 60, max_amount: 5000, fine_percent: 25 };
      if (!Number.isSafeInteger(robbery.success_chance_percent) || robbery.success_chance_percent < 1 || robbery.success_chance_percent > 100 ||
          !Number.isSafeInteger(robbery.cooldown_minutes) || robbery.cooldown_minutes < 1 || robbery.cooldown_minutes > 10080 ||
          !Number.isSafeInteger(robbery.max_amount) || robbery.max_amount < 1 || robbery.max_amount > 1000000000 ||
          !Number.isSafeInteger(robbery.fine_percent) || robbery.fine_percent < 1 || robbery.fine_percent > 100) { skipped++; continue; }
      const activityRewards = entry.activity_rewards || {
        chat: { enabled: true, reward: 5, cooldown_seconds: 60, daily_limit: 300 },
        voice: { enabled: true, reward: 10, interval_minutes: 10, daily_limit: 300 }
      };
      const chatReward = activityRewards.chat || {};
      const voiceReward = activityRewards.voice || {};
      if (typeof chatReward.enabled !== "boolean" || !Number.isSafeInteger(chatReward.reward) || chatReward.reward < 1 || chatReward.reward > 10000 ||
          !Number.isSafeInteger(chatReward.cooldown_seconds) || chatReward.cooldown_seconds < 15 || chatReward.cooldown_seconds > 3600 ||
          !Number.isSafeInteger(chatReward.daily_limit) || chatReward.daily_limit < 1 || chatReward.daily_limit > 1000000 ||
          typeof voiceReward.enabled !== "boolean" || !Number.isSafeInteger(voiceReward.reward) || voiceReward.reward < 1 || voiceReward.reward > 10000 ||
          !Number.isSafeInteger(voiceReward.interval_minutes) || voiceReward.interval_minutes < 5 || voiceReward.interval_minutes > 120 ||
          !Number.isSafeInteger(voiceReward.daily_limit) || voiceReward.daily_limit < 1 || voiceReward.daily_limit > 1000000) { skipped++; continue; }
      const rpg = entry.rpg || { enabled: true, activities: {} };
      const rpgActivityKeys = ["fishing", "mining", "exploration", "woodcutting", "hunting", "crafting", "pets", "professions", "market", "clubs", "golems", "races"];
      let validRpg = typeof rpg.enabled === "boolean" && Boolean(rpg.activities) && typeof rpg.activities === "object" && !Array.isArray(rpg.activities);
      const normalizedRpgActivities = {};
      for (const key of rpgActivityKeys) {
        const setting = rpg.activities?.[key] || { enabled: true, cooldown_seconds: 300, reward_xp: 10 };
        if (typeof setting.enabled !== "boolean" || !Number.isSafeInteger(setting.cooldown_seconds) || setting.cooldown_seconds < 0 || setting.cooldown_seconds > 86400 ||
            !Number.isSafeInteger(setting.reward_xp) || setting.reward_xp < 0 || setting.reward_xp > 1000000) validRpg = false;
        normalizedRpgActivities[key] = setting;
      }
      if (!validRpg) { skipped++; continue; }
      const market = { enabled:true, listing_fee_percent:2, sale_tax_percent:5, max_active_listings:10, listing_duration_hours:168, min_unit_price:1, max_unit_price:100000000, allow_auctions:false, auction_min_increment:10, auction_duration_hours:48, max_quantity:10000, ...(rpg.market_settings || {}) };
      const marketRanges = { listing_fee_percent:[0,25], sale_tax_percent:[0,25], max_active_listings:[1,100], listing_duration_hours:[1,720], min_unit_price:[1,1000000000], max_unit_price:[1,1000000000], auction_min_increment:[1,1000000000], auction_duration_hours:[1,168], max_quantity:[1,1000000] };
      let validMarket = typeof market.enabled === "boolean" && typeof market.allow_auctions === "boolean";
      for (const [key,[min,max]] of Object.entries(marketRanges)) if (!Number.isSafeInteger(market[key]) || market[key] < min || market[key] > max) validMarket = false;
      if (market.min_unit_price > market.max_unit_price) validMarket = false;
      if (!validMarket) { skipped++; continue; }
      const clubsSettings = { enabled:true, creation_cost:5000, max_members:25, xp_per_coin_donated:1, level_xp_base:1000, bank_deposit_limit:1000000, allow_member_deposits:true, allow_member_withdrawals:false, upgrades_enabled:true, upgrade_cost_multiplier:2, ...(rpg.clubs_settings || {}) };
      const clubsRanges = { creation_cost:[0,1000000000], max_members:[2,1000], xp_per_coin_donated:[0,1000], level_xp_base:[100,100000000], bank_deposit_limit:[1,1000000000], upgrade_cost_multiplier:[1,100] };
      let validClubs = typeof clubsSettings.enabled==="boolean" && typeof clubsSettings.allow_member_deposits==="boolean" && typeof clubsSettings.allow_member_withdrawals==="boolean" && typeof clubsSettings.upgrades_enabled==="boolean";
      for (const [key,[min,max]] of Object.entries(clubsRanges)) if (!Number.isSafeInteger(clubsSettings[key]) || clubsSettings[key]<min || clubsSettings[key]>max) validClubs=false;
      const golemsSettings = { enabled:true, purchase_cost:10000, max_per_user:3, collection_interval_minutes:60, max_storage_per_golem:100, maintenance_interval_hours:24, maintenance_cost:250, upgrade_base_cost:2500, max_level:10, allowed_activities:["fishing","mining","exploration","woodcutting"], ...(rpg.golems_settings || {}) };
      const golemRanges = { purchase_cost:[1,1000000000], max_per_user:[1,50], collection_interval_minutes:[5,10080], max_storage_per_golem:[1,1000000], maintenance_interval_hours:[1,720], maintenance_cost:[0,100000000], upgrade_base_cost:[1,100000000], max_level:[1,100] };
      let validGolems = typeof golemsSettings.enabled==="boolean" && Array.isArray(golemsSettings.allowed_activities) && golemsSettings.allowed_activities.length>0 && golemsSettings.allowed_activities.every(x=>["fishing","mining","exploration","woodcutting"].includes(x));
      for (const [key,[min,max]] of Object.entries(golemRanges)) if (!Number.isSafeInteger(golemsSettings[key]) || golemsSettings[key]<min || golemsSettings[key]>max) validGolems=false;
      if (!validClubs || !validGolems) { skipped++; continue; }
      const normalizedRpg = { enabled: rpg.enabled, activities: normalizedRpgActivities, market_settings: market, clubs_settings: clubsSettings, golems_settings: golemsSettings };
      const activities = entry.activities || {};
      for (const command of ["work", "crime", "slut"]) {
        const messages = activities[command] || {};
        for (const key of ["success", "failure"]) {
          if (messages[key] !== undefined) {
            const list = Array.isArray(messages[key]) ? messages[key] : [messages[key]];
            if (!list.length || list.length > 20 || list.some(message => typeof message !== "string" || !message.trim() || message.length > 1500)) {
              throw new Error("Lista de mensajes personalizados inválida para " + command + ".");
            }
          }
        }
      }
      if (!Array.isArray(entry.role_salaries || [])) { skipped++; continue; }
      const roleSalaries = entry.role_salaries || [];
      if (roleSalaries.length > 100 || roleSalaries.some(item => !item || !/^\d{17,20}$/.test(item.role_id || "") ||
          !Number.isSafeInteger(item.amount) || item.amount < 1 || item.amount > 10000000 ||
          typeof item.enabled !== "boolean")) { skipped++; continue; }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "INSERT INTO economy_settings (guild_id, settings, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (guild_id) DO UPDATE SET settings=economy_settings.settings || EXCLUDED.settings, updated_at=NOW()",
          [entry.guildId, JSON.stringify({ robbery, activities, activity_rewards: activityRewards, rpg: normalizedRpg })]
        );
        for (const item of entry.items) {
          if (!item || !/^[a-z0-9_-]{2,60}$/.test(item.item_key || "") ||
              typeof item.name !== "string" || !item.name.trim() || item.name.length > 100 ||
              !Number.isSafeInteger(item.price) || item.price < 1 ||
              !["roles","objects","experience","customization","packs","weekly"].includes(item.category) ||
              (item.stock !== null && (!Number.isSafeInteger(item.stock) || item.stock < 0))) {
            throw new Error("Artículo inválido en la configuración de " + entry.guildId);
          }
          await client.query(
            `INSERT INTO economy_shop_items
             (guild_id,item_key,name,description,category,price,stock,configured_stock,weekly_only,active,metadata,updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10::jsonb,NOW())
             ON CONFLICT (guild_id,item_key) DO UPDATE SET
               name=EXCLUDED.name, description=EXCLUDED.description, category=EXCLUDED.category,
               price=EXCLUDED.price,
               stock=CASE WHEN economy_shop_items.configured_stock IS DISTINCT FROM EXCLUDED.configured_stock
                 THEN EXCLUDED.stock ELSE economy_shop_items.stock END,
               configured_stock=EXCLUDED.configured_stock, weekly_only=EXCLUDED.weekly_only,
               active=EXCLUDED.active, metadata=EXCLUDED.metadata, updated_at=NOW()`,
            [entry.guildId,item.item_key,item.name,item.description || "",item.category,item.price,
             item.stock ?? null,Boolean(item.weekly_only),item.active !== false,JSON.stringify(item.metadata || {})]
          );
        }
        const keys = entry.items.map(item => item.item_key);
        if (keys.length) {
          await client.query(
            "UPDATE economy_shop_items SET active=FALSE, updated_at=NOW() WHERE guild_id=$1 AND NOT (item_key = ANY($2::varchar[]))",
            [entry.guildId, keys]
          );
        } else {
          await client.query("UPDATE economy_shop_items SET active=FALSE, updated_at=NOW() WHERE guild_id=$1", [entry.guildId]);
        }
        await client.query("COMMIT");
        await syncEconomyRoleSalaries(entry.guildId, roleSalaries);
        applied++;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        skipped++;
        console.error("[ECONOMÍA] No se pudo sincronizar la tienda de " + entry.guildId + ":", error);
      } finally { client.release(); }
    }
    if (applied) console.log(`[ECONOMÍA] Tiendas sincronizadas: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[ECONOMÍA] Error sincronizando catálogo:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}

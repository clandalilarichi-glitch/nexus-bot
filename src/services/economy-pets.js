import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordWeeklyMissionProgress } from "./economy.js";

async function isPetSystemEnabled(guildId) {
  const result = await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1", [guildId]);
  const rpg = result.rows[0]?.settings?.rpg;
  return rpg?.enabled !== false && rpg?.activities?.pets?.enabled !== false;
}

async function getPetSettings(client) {
  const result = await client.query("SELECT settings FROM economy_pet_settings WHERE settings_key='global'");
  return { egg_price: 500, food_price: 25, xp_per_level: 100, care_hunger_reduction: 40, care_happiness_gain: 15, training_xp: 25, training_cooldown_seconds: 7200, training_happiness_cost: 8, training_hunger_gain: 10, adventure_min_reward: 100, adventure_max_reward: 200, adventure_xp: 35, adventure_cooldown_seconds: 21600, adventure_hunger_cost: 15, adventure_happiness_gain: 5, adventure_max_hunger: 80, adventure_min_happiness: 20, ...(result.rows[0]?.settings || {}) };
}


export const economyPetCommandDefinitions = [
  new SlashCommandBuilder().setName("pet").setDescription("Gestiona tus mascotas RPG.")
    .addSubcommand(s=>s.setName("egg").setDescription("Compra un huevo misterioso por 500 monedas."))
    .addSubcommand(s=>s.setName("hatch").setDescription("Abre un huevo que haya terminado de incubarse."))
    .addSubcommand(s=>s.setName("list").setDescription("Consulta tu colección de mascotas."))
    .addSubcommand(s=>s.setName("active").setDescription("Elige tu mascota activa.")
      .addStringOption(o=>o.setName("mascota").setDescription("ID corto de la mascota de tu colección.").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s=>s.setName("food").setDescription("Compra comida para tus mascotas.").addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad (1-10).").setMinValue(1).setMaxValue(10)))
    .addSubcommand(s=>s.setName("care").setDescription("Cuida a tu mascota activa usando comida."))
    .addSubcommand(s=>s.setName("train").setDescription("Entrena a tu mascota activa para ganar experiencia."))
    .addSubcommand(s=>s.setName("adventure").setDescription("Envía a tu mascota activa a una aventura."))
    .toJSON()
];

function pickSpecies(rows) {
  const available=rows.filter(p=>p.active&&Number(p.weight)>0);
  const total=available.reduce((sum,p)=>sum+Number(p.weight),0);
  if(!total) throw new Error("No hay especies de mascotas activas.");
  let roll=Math.random()*total;
  for(const pet of available){roll-=Number(p.weight);if(roll<0)return pet;}
  return available[0];
}
function rarityLabel(value) {
  return ({common:"Común",uncommon:"Poco común",rare:"Rara",epic:"Épica",legendary:"Legendaria",mythic:"Mítica"})[value]||value;
}
async function ensurePetProfile(client,userId) {
  await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
  await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
}
async function buyEgg(interaction) {
  const c=await pool.connect();
  try {
    await c.query("BEGIN"); await ensurePetProfile(c,interaction.user.id);
    const settings=await getPetSettings(c);
    const wallet=await c.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    if(Number(wallet.rows[0].balance)<settings.egg_price){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Necesitas **"+settings.egg_price+" monedas** para comprar un huevo.",ephemeral:true});}
    const speciesRows=await c.query("SELECT species_key,name,rarity,hatch_seconds,metadata,active FROM economy_pet_species WHERE active=TRUE");
    const species=pickSpecies(speciesRows.rows.map(row=>({...row,weight:Number(row.metadata?.weight||0),emoji:row.metadata?.emoji||"🐾"})));
    const next=Number(wallet.rows[0].balance)-settings.egg_price;
    await c.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,next,settings.egg_price]);
    await c.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'pet_egg_purchase',$4,$5,$6::jsonb)",
      [interaction.user.id,-settings.egg_price,next,interaction.guildId,"pet-egg:"+interaction.id,JSON.stringify({price:settings.egg_price})]);
    await c.query("INSERT INTO economy_eggs(owner_id,egg_item_key,started_at,hatches_at,metadata) VALUES($1,'egg_mysterious',NOW(),NOW()+($2 * INTERVAL '1 second'),$3::jsonb)",[interaction.user.id,Number(species.hatch_seconds),JSON.stringify({species_key:species.species_key})]);
    await c.query("COMMIT");
    return replyEmbed(interaction, {content:"🥚 Has comprado un **Huevo misterioso**. Su incubación dura "+Math.ceil(Number(species.hatch_seconds)/60)+" minutos. Usa `/pet hatch` cuando esté listo. Saldo: **"+next+"** monedas.",ephemeral:true});
  } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
}
async function hatchEgg(interaction) {
  const c=await pool.connect();
  try {
    await c.query("BEGIN"); await ensurePetProfile(c,interaction.user.id);
    await c.query("SELECT user_id FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    const egg=await c.query("SELECT egg_id,metadata FROM economy_eggs WHERE owner_id=$1 AND hatched_at IS NULL AND hatches_at<=NOW() ORDER BY hatches_at LIMIT 1 FOR UPDATE",[interaction.user.id]);
    if(!egg.rowCount){const pending=await c.query("SELECT MIN(hatches_at) AS next FROM economy_eggs WHERE owner_id=$1 AND hatched_at IS NULL",[interaction.user.id]);await c.query("ROLLBACK");
      const next=pending.rows[0]?.next;return replyEmbed(interaction, {content:next?"Tu huevo sigue incubándose. Podrás abrirlo <t:"+Math.floor(new Date(next).getTime()/1000)+":R>.":"No tienes huevos listos para abrir. Compra uno con `/pet egg`.",ephemeral:true});}
    const speciesResult=await c.query("SELECT species_key,name,rarity,metadata FROM economy_pet_species WHERE species_key=$1",[egg.rows[0].metadata?.species_key]);
    if(!speciesResult.rowCount){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"La especie asignada a este huevo ya no está disponible. Contacta con soporte.",ephemeral:true});}
    const species={...speciesResult.rows[0],emoji:speciesResult.rows[0].metadata?.emoji||"🐾"};
    const created=await c.query("INSERT INTO economy_pets(owner_id,species_key,active,metadata) VALUES($1,$2,NOT EXISTS(SELECT 1 FROM economy_pets WHERE owner_id=$1 AND active=TRUE),$3::jsonb) RETURNING pet_id,active",[interaction.user.id,species.species_key,JSON.stringify({rarity:species.rarity})]);
    await c.query("UPDATE economy_eggs SET hatched_at=NOW(),result_pet_id=$2 WHERE egg_id=$1",[egg.rows[0].egg_id,created.rows[0].pet_id]);
    await c.query("COMMIT");
    return replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x8e44ad).setTitle("🥚 ¡Tu huevo ha eclosionado!").setDescription(species.emoji+" **"+species.name+"**\nRareza: **"+rarityLabel(species.rarity)+"**"+(created.rows[0].active?"\nYa es tu mascota activa.":"\nUsa `/pet active` para activarla."))],ephemeral:true});
  } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
}
async function listPets(interaction) {
  const r=await pool.query("SELECT p.pet_id,p.nickname,p.level,p.xp,p.happiness,p.hunger,p.active,s.name,s.rarity,s.metadata FROM economy_pets p JOIN economy_pet_species s USING(species_key) WHERE p.owner_id=$1 ORDER BY p.acquired_at",[interaction.user.id]);
  const eggs=await pool.query("SELECT COUNT(*)::int AS count,MIN(hatches_at) FILTER(WHERE hatches_at>NOW()) AS next FROM economy_eggs WHERE owner_id=$1 AND hatched_at IS NULL",[interaction.user.id]);
  const lines=r.rows.map(p=>(p.active?"⭐ ":"")+"**"+(p.nickname||p.name)+"** · "+rarityLabel(p.rarity)+" · Nv. "+p.level+" · XP "+p.xp+" · Felicidad "+p.happiness+" · Hambre "+p.hunger+"\nID: `"+p.pet_id.slice(0,8)+"`");
  const description=(lines.join("\n\n")||"Todavía no tienes mascotas.")+"\n\n🥚 Huevos incubándose: **"+eggs.rows[0].count+"**";
  return replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x3498db).setTitle("🐾 Tu colección").setDescription(description)],ephemeral:true});
}
async function selectActive(interaction) {
  const shortId=interaction.options.getString("mascota");
  const c=await pool.connect();
  try{await c.query("BEGIN");
    await c.query("SELECT user_id FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    const pet=await c.query("SELECT pet_id FROM economy_pets WHERE owner_id=$1 AND pet_id::text LIKE $2 LIMIT 1 FOR UPDATE",[interaction.user.id,shortId+"%"]);
    if(!pet.rowCount){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No encuentro esa mascota en tu colección. Consulta `/pet list`.",ephemeral:true});}
    await c.query("UPDATE economy_pets SET active=FALSE WHERE owner_id=$1",[interaction.user.id]);
    await c.query("UPDATE economy_pets SET active=TRUE WHERE pet_id=$1",[pet.rows[0].pet_id]);
    await c.query("COMMIT");return replyEmbed(interaction, {content:"⭐ Tu mascota activa ha sido actualizada.",ephemeral:true});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function activePet(c,userId,lock=false) {
  const r=await c.query("SELECT p.pet_id,p.level,p.xp,p.happiness,p.hunger,p.metadata,s.name,s.rarity FROM economy_pets p JOIN economy_pet_species s USING(species_key) WHERE p.owner_id=$1 AND p.active=TRUE LIMIT 1"+(lock?" FOR UPDATE OF p":""),[userId]);
  return r.rows[0]||null;
}
async function buyPetFood(interaction) {
  const quantity=interaction.options.getInteger("cantidad")??1;
  const c=await pool.connect();
  try {
    await c.query("BEGIN");
    await ensurePetProfile(c,interaction.user.id);
    const settings=await getPetSettings(c);
    const cost=settings.food_price*quantity;
    const wallet=await c.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    if(Number(wallet.rows[0].balance)<cost){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Necesitas **"+cost+" monedas** para comprar "+quantity+" comida(s).",ephemeral:true});}
    const balance=Number(wallet.rows[0].balance)-cost;
    await c.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,balance,cost]);
    await c.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,'pet_food',$2) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[interaction.user.id,quantity]);
    await c.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'pet_food_purchase',$4,$5,$6::jsonb)",[interaction.user.id,-cost,balance,interaction.guildId,"pet-food:"+interaction.id,JSON.stringify({quantity,unitPrice:settings.food_price})]);
    await c.query("COMMIT");
    return replyEmbed(interaction, {content:"🥣 Has comprado "+quantity+" comida(s) para mascotas por "+cost+" monedas. Saldo: "+balance+".",ephemeral:true});
  } catch(error){await c.query("ROLLBACK").catch(()=>{});throw error;}
  finally{c.release();}
}

async function carePet(interaction) {
  const c=await pool.connect();
  try{await c.query("BEGIN");const settings=await getPetSettings(c);
    const pet=await activePet(c,interaction.user.id,true);
    if(!pet){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No tienes una mascota activa. Usa `/pet list`.",ephemeral:true});}
    const food=await c.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key='pet_food' FOR UPDATE",[interaction.user.id]);
    if(!food.rowCount||Number(food.rows[0].quantity)<1){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Necesitas **1 comida para mascotas**. Consigue más con `/pet food`.",ephemeral:true});}
    await c.query("UPDATE economy_global_inventory SET quantity=quantity-1,updated_at=NOW() WHERE user_id=$1 AND item_key='pet_food'",[interaction.user.id]);
    await c.query("UPDATE economy_pets SET hunger=GREATEST(0,hunger-$2),happiness=LEAST(100,happiness+$3),last_cared_at=NOW() WHERE pet_id=$1",[pet.pet_id,settings.care_hunger_reduction,settings.care_happiness_gain]);
    await c.query("COMMIT");return replyEmbed(interaction, {content:"🧡 Has cuidado de **"+pet.name+"**. Ha comido y está más feliz.",ephemeral:true});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function trainPet(interaction) {
  const c=await pool.connect();
  try{await c.query("BEGIN");const settings=await getPetSettings(c);const pet=await activePet(c,interaction.user.id,true);
    if(!pet){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No tienes una mascota activa.",ephemeral:true});}
    const cd=await c.query("SELECT expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key='pet_training' FOR UPDATE",[interaction.user.id]);
    if(cd.rowCount&&new Date(cd.rows[0].expires_at)>new Date()){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu mascota necesita descansar. Podrás entrenarla <t:"+Math.floor(new Date(cd.rows[0].expires_at).getTime()/1000)+":R>.",ephemeral:true});}
    if(Number(pet.happiness)<settings.adventure_min_happiness){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu mascota está demasiado triste para entrenar. Cuídala primero.",ephemeral:true});}
    const xp=settings.training_xp, total=Number(pet.xp)+xp, levels=Math.floor(total/settings.xp_per_level)-Math.floor(Number(pet.xp)/settings.xp_per_level);
    await c.query("UPDATE economy_pets SET xp=$2,level=level+$3,happiness=GREATEST(0,happiness-$4),hunger=LEAST(100,hunger+$5) WHERE pet_id=$1",[pet.pet_id,total,levels,settings.training_happiness_cost,settings.training_hunger_gain]);
    await c.query("INSERT INTO economy_global_cooldowns(user_id,activity_key,last_used_at,expires_at) VALUES($1,'pet_training',NOW(),NOW()+($2 * INTERVAL '1 second')) ON CONFLICT(user_id,activity_key) DO UPDATE SET last_used_at=NOW(),expires_at=NOW()+($2 * INTERVAL '1 second')",[interaction.user.id,settings.training_cooldown_seconds]);
    await c.query("COMMIT");return replyEmbed(interaction, {content:"🏅 Entrenamiento completado: **+"+xp+" XP** para "+pet.name+". Nivel actual: **"+(Number(pet.level)+levels)+"**.",ephemeral:true});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function petAdventure(interaction) {
  const c=await pool.connect();
  try{await c.query("BEGIN");await ensurePetProfile(c,interaction.user.id);const settings=await getPetSettings(c);const pet=await activePet(c,interaction.user.id,true);
    if(!pet){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Necesitas una mascota activa para explorar. Usa `/pet list`.",ephemeral:true});}
    const cd=await c.query("SELECT expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key='pet_adventure' FOR UPDATE",[interaction.user.id]);
    if(cd.rowCount&&new Date(cd.rows[0].expires_at)>new Date()){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu mascota sigue de aventura. Podrá salir de nuevo <t:"+Math.floor(new Date(cd.rows[0].expires_at).getTime()/1000)+":R>.",ephemeral:true});}
    if(Number(pet.hunger)>settings.adventure_max_hunger||Number(pet.happiness)<settings.adventure_min_happiness){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu mascota necesita comida o cuidados antes de salir de aventura.",ephemeral:true});}
    const coins=settings.adventure_min_reward+Math.floor(Math.random()*(settings.adventure_max_reward-settings.adventure_min_reward+1)),xp=settings.adventure_xp;
    await c.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    const w=await c.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    const balance=Number(w.rows[0].balance)+coins;
    await c.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,balance,coins]);
    await c.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'pet_adventure',$4,$5,$6::jsonb)",[interaction.user.id,coins,balance,interaction.guildId,"pet-adventure:"+interaction.id,JSON.stringify({petId:pet.pet_id})]);
    const total=Number(pet.xp)+xp,levels=Math.floor(total/settings.xp_per_level)-Math.floor(Number(pet.xp)/settings.xp_per_level);
    await c.query("UPDATE economy_pets SET xp=$2,level=level+$3,hunger=LEAST(100,hunger+$4),happiness=LEAST(100,happiness+$5) WHERE pet_id=$1",[pet.pet_id,total,levels,settings.adventure_hunger_cost,settings.adventure_happiness_gain]);
    await c.query("INSERT INTO economy_global_cooldowns(user_id,activity_key,last_used_at,expires_at) VALUES($1,'pet_adventure',NOW(),NOW()+($2 * INTERVAL '1 second')) ON CONFLICT(user_id,activity_key) DO UPDATE SET last_used_at=NOW(),expires_at=NOW()+($2 * INTERVAL '1 second')",[interaction.user.id,settings.adventure_cooldown_seconds]);
    await c.query("COMMIT");
    await recordWeeklyMissionProgress({guildId:interaction.guildId,userId:interaction.user.id,type:"pet_adventure",amount:1});
    return replyEmbed(interaction, {content:"🧭 **Aventura completada** con "+pet.name+": has encontrado **"+coins+" monedas** y tu mascota gana **"+xp+" XP**. Saldo: **"+balance+"**.",ephemeral:true});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function autocompletePet(interaction) {
  const r=await pool.query("SELECT pet_id,nickname,s.name FROM economy_pets p JOIN economy_pet_species s USING(species_key) WHERE owner_id=$1 ORDER BY acquired_at LIMIT 25",[interaction.user.id]);
  await interaction.respond(r.rows.map(p=>({name:((p.nickname||p.name)+" · "+p.pet_id.slice(0,8)).slice(0,100),value:p.pet_id.slice(0,8)})));
}
export async function handleEconomyPetInteraction(interaction) {
  if(interaction.isAutocomplete()){
    if(interaction.commandName==="pet"&&interaction.options.getSubcommand()==="active"){
      if(!(await isPetSystemEnabled(interaction.guildId))) return interaction.respond([]);
      await autocompletePet(interaction);
    }
    return;
  }
  if(!interaction.isChatInputCommand()||interaction.commandName!=="pet"||!interaction.inGuild())return;
  try {
    if(!(await isPetSystemEnabled(interaction.guildId))){
      await replyEmbed(interaction, {content:"El sistema de mascotas RPG está desactivado en este servidor.",ephemeral:true});
      return;
    }
    const sub=interaction.options.getSubcommand();
    if(sub==="egg")return await buyEgg(interaction);
    if(sub==="hatch")return await hatchEgg(interaction);
    if(sub==="list")return await listPets(interaction);
    if(sub==="active")return await selectActive(interaction);
    if(sub==="food")return await buyPetFood(interaction);
    if(sub==="care")return await carePet(interaction);
    if(sub==="train")return await trainPet(interaction);
    if(sub==="adventure")return await petAdventure(interaction);
  } catch(error) {
    console.error("[ECONOMÍA RPG] Error en mascotas:",error);
    const payload={content:"No se pudo completar la acción de mascota. Inténtalo de nuevo más tarde.",ephemeral:true};
    if(interaction.replied||interaction.deferred) await followUpEmbed(interaction, payload).catch(()=>{});
    else await replyEmbed(interaction, payload).catch(()=>{});
  }
}

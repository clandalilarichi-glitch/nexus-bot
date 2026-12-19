import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { randomInt } from "node:crypto";
import { pool } from "../database/database.js";

const GAMES = {
  fetch: {
    itemKey:"bait_worm", itemLabel:"1 gusano", rewardType:"fish",
    cooldown:3600, petXp:20, hunger:8, happiness:2,
    title:"¡Tu mascota ha pescado!"
  },
  treasure: {
    itemKey:"explore_compass", itemLabel:"una brújula olvidada", rewardType:"treasure",
    cooldown:21600, petXp:35, hunger:12, happiness:5,
    title:"¡Tesoro encontrado!"
  }
};

export const economyRpgPetGameCommandDefinitions = [
  new SlashCommandBuilder().setName("petgame").setDescription("Juega con tu mascota usando objetos de tu inventario.")
    .addSubcommand(s=>s.setName("fetch").setDescription("Tu mascota pesca con un gusano como cebo."))
    .addSubcommand(s=>s.setName("treasure").setDescription("Tu mascota busca tesoros guiada por una brújula."))
    .toJSON()
];

function chooseReward(rows,petLevel,happiness) {
  const rarityBase={common:60,uncommon:25,rare:10,epic:4,legendary:1,mythic:0.25};
  const adjusted=rows.map(row=>{
    const base=rarityBase[String(row.rarity).toLowerCase()]||1;
    const bonus=1+Math.min(10,Math.max(0,petLevel-1))*0.06+Math.max(0,happiness-50)/250;
    return {row,weight:base*(["rare","epic","legendary","mythic"].includes(String(row.rarity).toLowerCase())?bonus:1)};
  });
  const total=adjusted.reduce((sum,x)=>sum+x.weight,0);
  if(!total)return null;
  let roll=randomInt(0,1000000)/1000000*total;
  for(const entry of adjusted){roll-=entry.weight;if(roll<0)return entry.row;}
  return adjusted[adjusted.length-1]?.row||null;
}

async function playPetGame(interaction,gameKey) {
  const cfg=GAMES[gameKey],userId=interaction.user.id,client=await pool.connect();
  let outcome;
  try {
    await client.query("BEGIN");
    const guild=await client.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[interaction.guildId]);
    const rpg=guild.rows[0]?.settings?.rpg;
    if(rpg?.enabled===false||rpg?.activities?.pets?.enabled===false){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"El sistema de mascotas RPG está desactivado en este servidor.",ephemeral:true});
      return;
    }
    await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
    const petResult=await client.query(
      "SELECT p.pet_id,p.nickname,p.level,p.xp,p.happiness,p.hunger,s.name FROM economy_pets p JOIN economy_pet_species s USING(species_key) WHERE p.owner_id=$1 AND p.active=TRUE FOR UPDATE OF p",
      [userId]
    );
    if(!petResult.rowCount){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Necesitas una mascota activa. Usa /pet active para elegirla.",ephemeral:true});
      return;
    }
    const pet=petResult.rows[0],petName=pet.nickname||pet.name;
    if(Number(pet.hunger)>75||Number(pet.happiness)<40){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Tu mascota necesita comer o recibir cuidados antes de jugar. Usa /pet care.",ephemeral:true});
      return;
    }
    const cooldownKey="petgame:"+gameKey;
    await client.query("INSERT INTO economy_global_cooldowns(user_id,activity_key,last_used_at,expires_at) VALUES($1,$2,NOW(),NOW()) ON CONFLICT DO NOTHING",[userId,cooldownKey]);
    const cd=await client.query("SELECT expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key=$2 FOR UPDATE",[userId,cooldownKey]);
    if(cd.rowCount&&new Date(cd.rows[0].expires_at)>new Date()){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Tu mascota necesita descansar. Podrá volver a jugar <t:"+Math.floor(new Date(cd.rows[0].expires_at).getTime()/1000)+":R>.",ephemeral:true});
      return;
    }
    const required=await client.query("SELECT item_key,name,item_type,active,stackable FROM economy_items WHERE item_key=$1 FOR SHARE",[cfg.itemKey]);
    if(!required.rowCount||!required.rows[0].active){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"El objeto necesario para este juego no está disponible en el catálogo RPG.",ephemeral:true});
      return;
    }
    const inventory=await client.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[userId,cfg.itemKey]);
    if(!inventory.rowCount||Number(inventory.rows[0].quantity)<1){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:gameKey==="fetch"?"Necesitas 1 gusano en tu inventario para que tu mascota pueda pescar.":"Necesitas una brújula olvidada en tu inventario para buscar tesoros.",ephemeral:true});
      return;
    }
    if((gameKey==="fetch"&&required.rows[0].item_type!=="bait")||(gameKey==="treasure"&&required.rows[0].item_type!=="collectible")){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"El objeto de cebo configurado no es válido. No se ha consumido.",ephemeral:true});
      return;
    }
    const rewards=await client.query(
      "SELECT item_key,name,rarity,max_stack FROM economy_items WHERE active=TRUE AND stackable=TRUE AND item_type=$1 ORDER BY item_key",
      [cfg.rewardType]
    );
    if(!rewards.rowCount){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"No hay recompensas activas para este juego. No se ha consumido ningún objeto.",ephemeral:true});
      return;
    }
    const reward=chooseReward(rewards.rows,Number(pet.level),Number(pet.happiness));
    if(!reward)throw new Error("No se pudo seleccionar un objeto de recompensa.");
    const current=await client.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[userId,reward.item_key]);
    if(Number(current.rows[0]?.quantity||0)+1>Number(reward.max_stack)){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"No tienes espacio en la pila de "+reward.name+". Guarda objetos en /chest antes de jugar.",ephemeral:true});
      return;
    }
    const run=await client.query(
      "INSERT INTO economy_pet_game_runs(interaction_id,user_id,pet_id,game_key,required_item_key,reward_item_key,pet_xp) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(interaction_id) DO NOTHING RETURNING interaction_id",
      [interaction.id,userId,pet.pet_id,gameKey,cfg.itemKey,reward.item_key,cfg.petXp]
    );
    if(!run.rowCount)throw new Error("Esta partida ya se había procesado.");
    if(gameKey==="fetch"){
      await client.query("UPDATE economy_global_inventory SET quantity=quantity-1,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",[userId,cfg.itemKey]);
      await client.query("DELETE FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 AND quantity=0",[userId,cfg.itemKey]);
    }
    await client.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,1) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+1,updated_at=NOW()",[userId,reward.item_key]);
    const petXp=Number(pet.xp)+cfg.petXp;
    const petSettings=await client.query("SELECT settings FROM economy_pet_settings WHERE settings_key='global'");
    const xpPerLevel=Number(petSettings.rows[0]?.settings?.xp_per_level||100);
    const levels=Math.floor(petXp/xpPerLevel)-Math.floor(Number(pet.xp)/xpPerLevel);
    await client.query(
      "UPDATE economy_pets SET xp=$2,level=level+$3,hunger=LEAST(100,hunger+$4),happiness=LEAST(100,happiness+$5) WHERE pet_id=$1",
      [pet.pet_id,petXp,levels,cfg.hunger,cfg.happiness]
    );
    await client.query(
      "INSERT INTO economy_global_cooldowns(user_id,activity_key,last_used_at,expires_at) VALUES($1,$2,NOW(),NOW()+($3::int*INTERVAL '1 second')) ON CONFLICT(user_id,activity_key) DO UPDATE SET last_used_at=NOW(),expires_at=NOW()+($3::int*INTERVAL '1 second')",
      [userId,cooldownKey,cfg.cooldown]
    );
    await client.query("COMMIT");
    outcome={petName,gameKey,rewardName:reward.name,rewardRarity:reward.rarity,petXp:cfg.petXp,newLevel:Number(pet.level)+levels,levelUp:levels>0,consumedName:required.rows[0].name};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    console.error("[JUEGOS DE MASCOTAS] Error:",error);
    await replyEmbed(interaction, {content:"No se pudo completar el juego. No se ha consumido ningún objeto.",ephemeral:true}).catch(()=>{});
    return;
  } finally { client.release(); }
  await replyEmbed(interaction, {
    embeds:[new EmbedBuilder().setColor(0x57f287).setTitle(cfg.title)
      .setDescription("**"+outcome.petName+"** ha conseguido **"+outcome.rewardName+"** ("+outcome.rewardRarity+").")
      .addFields(
        {name:"Objeto utilizado",value:outcome.consumedName,inline:true},
        {name:"Experiencia de mascota",value:"+"+outcome.petXp+" XP",inline:true},
        {name:"Nivel",value:String(outcome.newLevel)+(outcome.levelUp?" · ¡Subió de nivel!":""),inline:true}
      ).setFooter({text:"Los objetos y la mascota se actualizan de forma atómica en tu inventario global."})],
    ephemeral:true
  });
}

export async function handleEconomyRpgPetGameInteraction(interaction) {
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="petgame")return;
  try {
    const sub=interaction.options.getSubcommand();
    if(sub==="fetch"||sub==="treasure")await playPetGame(interaction,sub);
  } catch(error) {
    console.error("[JUEGOS DE MASCOTAS] Error procesando comando:",error);
    await replyEmbed(interaction, {content:"No se pudo procesar el juego de mascotas.",ephemeral:true}).catch(()=>{});
  }
}

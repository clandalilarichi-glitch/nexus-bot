import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

export const economyRpgRaceCommandDefinitions = [
  new SlashCommandBuilder().setName("race").setDescription("Compite en carreras del mundo RPG.")
    .addSubcommand(s=>s.setName("list").setDescription("Consulta los circuitos y sus recompensas."))
    .addSubcommand(s=>s.setName("run").setDescription("Compite en un circuito y consigue recompensas.")
      .addStringOption(o=>o.setName("circuito").setDescription("Circuito en el que quieres competir.").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s=>s.setName("leaderboard").setDescription("Consulta los mejores tiempos de un circuito.")
      .addStringOption(o=>o.setName("circuito").setDescription("Circuito que quieres consultar.").setRequired(true).setAutocomplete(true)))
    .toJSON()
];

async function autocompleteRaces(interaction) {
  const focused=String(interaction.options.getFocused()||"").trim();
  try {
    const result=await pool.query(
      "SELECT race_key,name,required_level FROM economy_races WHERE active=TRUE AND ($1='' OR name ILIKE $2 OR race_key ILIKE $2) ORDER BY required_level,name LIMIT 25",
      [focused,"%"+focused+"%"]
    );
    await interaction.respond(result.rows.map(r=>({name:(r.name+" · Nivel "+r.required_level).slice(0,100),value:r.race_key})));
  } catch(error) {
    console.error("[CARRERAS RPG] Autocomplete:",error);
    await interaction.respond([]);
  }
}

async function listRaces(interaction) {
  const [races,profile]=await Promise.all([
    pool.query("SELECT race_key,name,description,required_level,energy_cost,cooldown_seconds,entry_fee,reward_coins,reward_xp,pet_bonus_percent FROM economy_races WHERE active=TRUE ORDER BY required_level,name"),
    pool.query("SELECT level,energy,max_energy FROM economy_profiles WHERE user_id=$1",[interaction.user.id])
  ]);
  if(!races.rowCount){await replyEmbed(interaction, {content:"Todavía no hay circuitos configurados en el mundo RPG.",ephemeral:true});return;}
  const player=profile.rows[0]||{level:1,energy:100,max_energy:100};
  const lines=races.rows.map(r=>{
    const locked=Number(player.level)<Number(r.required_level);
    return (locked?"🔒":"🏁")+" **"+r.name+"** · Nivel "+r.required_level+"\n"+r.description+
      "\nEnergía: "+r.energy_cost+" · Inscripción: "+Number(r.entry_fee).toLocaleString("es-ES")+" 🪙 · Recompensa: "+Number(r.reward_coins).toLocaleString("es-ES")+" 🪙 + "+r.reward_xp+" XP"+
      (Number(r.pet_bonus_percent)>0?" · Bonus mascota: hasta "+r.pet_bonus_percent+"%":"")+
      (locked?"\nTe faltan "+(Number(r.required_level)-Number(player.level))+" niveles.":"");
  });
  await replyEmbed(interaction, {content:"**CIRCUITOS RPG**\nNivel "+player.level+" · Energía "+player.energy+"/"+player.max_energy+"\n\n"+lines.join("\n\n").slice(0,3900),ephemeral:true});
}

async function runRace(interaction) {
  const raceKey=interaction.options.getString("circuito",true);
  const userId=interaction.user.id;
  const db=await pool.connect();
  let outcome;
  try {
    await db.query("BEGIN");
    const guild=await db.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[interaction.guildId]);
    const rpg=guild.rows[0]?.settings?.rpg;
    if(rpg?.enabled===false||rpg?.activities?.races?.enabled===false){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Las carreras RPG están desactivadas en este servidor.",ephemeral:true});
      return;
    }
    await db.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
    const profile=await db.query("SELECT level,xp,energy,max_energy,energy_updated_at FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
    const raceResult=await db.query("SELECT * FROM economy_races WHERE race_key=$1 AND active=TRUE FOR SHARE",[raceKey]);
    if(!raceResult.rowCount){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Ese circuito no existe o está desactivado.",ephemeral:true});
      return;
    }
    const race=raceResult.rows[0],player=profile.rows[0],level=Number(player.level);
    if(level<Number(race.required_level)){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Necesitas alcanzar el nivel "+race.required_level+" para competir en **"+race.name+"**.",ephemeral:true});
      return;
    }
    const cooldownKey="race:"+raceKey;
    await db.query("INSERT INTO economy_global_cooldowns(user_id,activity_key,last_used_at,expires_at) VALUES($1,$2,NOW(),NOW()) ON CONFLICT DO NOTHING",[userId,cooldownKey]);
    const cooldown=await db.query("SELECT expires_at,expires_at>NOW() AS active FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key=$2 FOR UPDATE",[userId,cooldownKey]);
    if(cooldown.rows[0]?.active){
      const timestamp=Math.floor(new Date(cooldown.rows[0].expires_at).getTime()/1000);
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Necesitas descansar antes de repetir este circuito. Podrás competir <t:"+timestamp+":R>.",ephemeral:true});
      return;
    }
    const now=Date.now(),updatedAt=new Date(player.energy_updated_at).getTime();
    const recovered=Math.min(Number(player.max_energy),Number(player.energy)+Math.max(0,Math.floor((now-updatedAt)/300000)));
    const energyTimestamp=recovered>=Number(player.max_energy)?new Date(now):new Date(updatedAt+Math.max(0,Math.floor((now-updatedAt)/300000))*300000);
    if(recovered<Number(race.energy_cost)){
      await db.query("UPDATE economy_profiles SET energy=$2,energy_updated_at=$3 WHERE user_id=$1",[userId,recovered,energyTimestamp]);
      await db.query("COMMIT");
      await replyEmbed(interaction, {content:"No tienes energía suficiente. Tienes **"+recovered+"/"+player.max_energy+"** y necesitas **"+race.energy_cost+"**.",ephemeral:true});
      return;
    }
    await db.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
    const wallet=await db.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[userId]);
    const balance=Number(wallet.rows[0].balance),fee=Number(race.entry_fee);
    if(balance<fee){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Necesitas "+fee.toLocaleString("es-ES")+" 🪙 para inscribirte. Tu saldo es "+balance.toLocaleString("es-ES")+" 🪙.",ephemeral:true});
      return;
    }
    const activePet=await db.query(
      "SELECT p.level,p.happiness,p.hunger,s.name FROM economy_pets p JOIN economy_pet_species s USING(species_key) WHERE p.owner_id=$1 AND p.active=TRUE LIMIT 1 FOR UPDATE OF p",
      [userId]
    );
    const pet=activePet.rows[0]||null;
    const configuredBonus=Number(race.pet_bonus_percent);
    const petBonus=pet&&Number(pet.hunger)<80&&Number(pet.happiness)>0
      ? Math.min(75,configuredBonus*(1+Math.max(0,Number(pet.level)-1)*0.05)*(Number(pet.happiness)/100))
      : 0;
    const baseTime=55000+Math.floor(Math.random()*40001);
    const levelBonus=Math.min(12,Math.max(0,level-1)*0.25);
    const resultScore=Math.max(20000,Math.round(baseTime/(1+petBonus/100+levelBonus/100)));
    const energyAfter=recovered-Number(race.energy_cost);
    const xpGain=Number(race.reward_xp),coins=Number(race.reward_coins);
    const newXp=Number(player.xp)+xpGain;
    if(!Number.isSafeInteger(newXp)||!Number.isSafeInteger(balance-fee+coins))throw new Error("La operación supera el límite numérico seguro.");
    const newLevel=Math.max(1,Math.floor(Math.sqrt(newXp/100))+1);
    const inserted=await db.query(
      "INSERT INTO economy_race_runs(interaction_id,user_id,race_key,result_score,won,entry_fee,reward_coins,reward_xp) VALUES($1,$2,$3,$4,TRUE,$5,$6,$7) ON CONFLICT(interaction_id) DO NOTHING RETURNING interaction_id",
      [interaction.id,userId,raceKey,resultScore,fee,coins,xpGain]
    );
    if(!inserted.rowCount)throw new Error("La carrera ya se había procesado.");
    let balanceAfter=balance;
    if(fee>0){
      balanceAfter-=fee;
      await db.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[userId,balanceAfter,fee]);
      await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'race_entry_fee',$4,$5,$6::jsonb)",[userId,-fee,balanceAfter,interaction.guildId,"race-fee:"+interaction.id,JSON.stringify({raceKey})]);
    }
    if(coins>0){
      balanceAfter+=coins;
      await db.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",[userId,balanceAfter,coins]);
      await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'race_reward',$4,$5,$6::jsonb)",[userId,coins,balanceAfter,interaction.guildId,"race-reward:"+interaction.id,JSON.stringify({raceKey,resultScore})]);
    }
    await db.query("UPDATE economy_profiles SET xp=$2,level=$3,energy=$4,energy_updated_at=$5,updated_at=NOW() WHERE user_id=$1",[userId,newXp,newLevel,energyAfter,energyTimestamp]);
    await db.query("UPDATE economy_global_cooldowns SET last_used_at=NOW(),expires_at=NOW()+($3::int*INTERVAL '1 second') WHERE user_id=$1 AND activity_key=$2",[userId,cooldownKey,Number(race.cooldown_seconds)]);
    const loot=[];
    for(const reward of race.reward_items||[]){
      const quantity=Number(reward.quantity);
      await db.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[userId,reward.item_key,quantity]);
      const item=await db.query("SELECT name FROM economy_items WHERE item_key=$1 AND active=TRUE",[reward.item_key]);
      loot.push(quantity+" × "+(item.rows[0]?.name||reward.item_key));
    }
    await db.query("COMMIT");
    outcome={raceName:race.name,resultScore,petName:pet?.name||null,petBonus,coins,fee,balanceAfter,xpGain,level:newLevel,levelUp:newLevel>level,energyAfter,maxEnergy:Number(player.max_energy),loot};
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    console.error("[CARRERAS RPG] Error en carrera:",error);
    await replyEmbed(interaction, {content:"No se pudo completar la carrera. No se ha aplicado ningún cobro ni recompensa.",ephemeral:true}).catch(()=>{});
    return;
  } finally { db.release(); }
  const seconds=(outcome.resultScore/1000).toFixed(2).replace(".",",");
  const embed=new EmbedBuilder().setColor(0x57f287).setTitle("🏁 ¡Carrera completada: "+outcome.raceName+"!")
    .setDescription("Has terminado el circuito en **"+seconds+" segundos**.")
    .addFields(
      {name:"Inscripción",value:outcome.fee.toLocaleString("es-ES")+" 🪙",inline:true},
      {name:"Recompensa",value:"+"+outcome.coins.toLocaleString("es-ES")+" 🪙",inline:true},
      {name:"Experiencia",value:"+"+outcome.xpGain+" XP"+(outcome.levelUp?" · ¡Subiste de nivel!":""),inline:true},
      {name:"Mascota",value:outcome.petName?(outcome.petName+" · Bonus "+outcome.petBonus.toFixed(1)+"%"):"Sin mascota activa",inline:true},
      {name:"Energía",value:outcome.energyAfter+"/"+outcome.maxEnergy,inline:true},
      {name:"Saldo global",value:outcome.balanceAfter.toLocaleString("es-ES")+" 🪙",inline:true},
      {name:"Premios adicionales",value:outcome.loot.join("\n")||"Sin objetos adicionales.",inline:false}
    ).setFooter({text:"Tu monedero, energía, experiencia y mascota activa se comparten entre servidores."});
  await replyEmbed(interaction, {embeds:[embed]});
}

async function raceLeaderboard(interaction) {
  const raceKey=interaction.options.getString("circuito",true);
  const race=await pool.query("SELECT name FROM economy_races WHERE race_key=$1 AND active=TRUE",[raceKey]);
  if(!race.rowCount){await replyEmbed(interaction, {content:"Ese circuito no existe o está desactivado.",ephemeral:true});return;}
  const rows=await pool.query(
    `SELECT DISTINCT ON (rr.user_id) rr.user_id,rr.result_score,rr.created_at
     FROM economy_race_runs rr WHERE rr.race_key=$1
     ORDER BY rr.user_id,rr.result_score ASC,rr.created_at ASC`,
    [raceKey]
  );
  const top=rows.rows.sort((a,b)=>Number(a.result_score)-Number(b.result_score)).slice(0,10);
  if(!top.length){await replyEmbed(interaction, {content:"Todavía no hay tiempos registrados en **"+race.rows[0].name+"**.",ephemeral:true});return;}
  const lines=top.map((row,index)=>((index===0?"🥇":index===1?"🥈":index===2?"🥉":(index+1)+".")+" <@"+row.user_id+"> — **"+(Number(row.result_score)/1000).toFixed(2).replace(".",",")+" s**"));
  await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🏆 Clasificación · "+race.rows[0].name).setDescription(lines.join("\n")).setFooter({text:"Se muestra el mejor tiempo personal de cada participante."})],ephemeral:true});
}

export async function handleEconomyRpgRaceInteraction(interaction) {
  if(interaction.isAutocomplete()){
    if(interaction.commandName==="race")await autocompleteRaces(interaction);
    return;
  }
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="race")return;
  try {
    const sub=interaction.options.getSubcommand();
    if(sub==="list")await listRaces(interaction);
    else if(sub==="run")await runRace(interaction);
    else if(sub==="leaderboard")await raceLeaderboard(interaction);
  } catch(error) {
    console.error("[CARRERAS RPG] Error:",error);
    await replyEmbed(interaction, {content:"No se pudo procesar el comando de carreras RPG.",ephemeral:true}).catch(()=>{});
  }
}

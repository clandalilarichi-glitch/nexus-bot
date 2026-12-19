import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordWeeklyMissionProgress } from "./economy.js";

export const economyRpgBossCommandDefinitions = [
  new SlashCommandBuilder().setName("boss").setDescription("Consulta y combate jefes del mundo RPG.")
    .addSubcommand(s=>s.setName("list").setDescription("Consulta los jefes disponibles y sus requisitos."))
    .addSubcommand(s=>s.setName("fight").setDescription("Enfréntate a un jefe y consigue recompensas.")
      .addStringOption(o=>o.setName("jefe").setDescription("Jefe al que quieres enfrentarte.").setRequired(true).setAutocomplete(true)))
    .toJSON()
];

async function autocompleteBosses(interaction) {
  const focused=String(interaction.options.getFocused()||"").trim();
  try {
    const result=await pool.query("SELECT boss_key,name,required_level FROM economy_bosses WHERE active=TRUE AND ($1='' OR name ILIKE $2 OR boss_key ILIKE $2) ORDER BY required_level,name LIMIT 25",[focused,"%"+focused+"%"]);
    await interaction.respond(result.rows.map(b=>({name:(b.name+" · Nivel "+b.required_level).slice(0,100),value:b.boss_key})));
  } catch(error) {
    console.error("[JEFES RPG] Autocomplete:",error);
    await interaction.respond([]);
  }
}

async function listBosses(interaction) {
  const [bosses,profile]=await Promise.all([
    pool.query("SELECT boss_key,name,description,required_level,max_hp,attack_min,attack_max,energy_cost,cooldown_seconds,reward_coins,reward_xp FROM economy_bosses WHERE active=TRUE ORDER BY required_level,name"),
    pool.query("SELECT level FROM economy_profiles WHERE user_id=$1",[interaction.user.id])
  ]);
  if(!bosses.rowCount){await replyEmbed(interaction, {content:"Todavía no hay jefes configurados en el mundo RPG.",ephemeral:true});return;}
  const level=Number(profile.rows[0]?.level||1);
  const lines=bosses.rows.map(b=>{
    const locked=level<Number(b.required_level);
    return (locked?"🔒":"⚔️")+" **"+b.name+"** · Nivel "+b.required_level+" · "+Number(b.max_hp).toLocaleString("es-ES")+" PV\n"+
      b.description+"\nEnergía: "+b.energy_cost+" · Ataque: "+b.attack_min+"–"+b.attack_max+" · Recompensa: "+Number(b.reward_coins).toLocaleString("es-ES")+" monedas y "+b.reward_xp+" XP"+
      (locked?"\nNecesitas "+(Number(b.required_level)-level)+" niveles más.":"");
  });
  await replyEmbed(interaction, {content:"**JEFES DEL MUNDO RPG**\nTu nivel: "+level+"\n\n"+lines.join("\n\n").slice(0,3900),ephemeral:true});
}

function randomInt(min,max) { return Math.floor(Math.random()*(max-min+1))+min; }

async function fightBoss(interaction) {
  const bossKey=interaction.options.getString("jefe",true);
  const userId=interaction.user.id;
  const db=await pool.connect();
  let outcome;
  try {
    await db.query("BEGIN");
    const guild=await db.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[interaction.guildId]);
    const rpg=guild.rows[0]?.settings?.rpg;
    if(rpg?.enabled===false||rpg?.activities?.hunting?.enabled===false){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Las cacerías y los jefes RPG están desactivados en este servidor.",ephemeral:true});
      return;
    }
    await db.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
    const profile=await db.query("SELECT level,xp,energy,max_energy,energy_updated_at FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
    const bossResult=await db.query("SELECT * FROM economy_bosses WHERE boss_key=$1 AND active=TRUE FOR SHARE",[bossKey]);
    if(!bossResult.rowCount){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Ese jefe no existe o está desactivado.",ephemeral:true});
      return;
    }
    const boss=bossResult.rows[0],player=profile.rows[0],level=Number(player.level);
    if(level<Number(boss.required_level)){
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Necesitas alcanzar el nivel "+boss.required_level+" para combatir contra **"+boss.name+"**.",ephemeral:true});
      return;
    }
    const cooldownKey="boss:"+bossKey;
    await db.query("INSERT INTO economy_global_cooldowns(user_id,activity_key,last_used_at,expires_at) VALUES($1,$2,NOW(),NOW()) ON CONFLICT DO NOTHING",[userId,cooldownKey]);
    const cooldown=await db.query("SELECT expires_at,expires_at>NOW() AS active FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key=$2 FOR UPDATE",[userId,cooldownKey]);
    if(cooldown.rows[0].active){
      const timestamp=Math.floor(new Date(cooldown.rows[0].expires_at).getTime()/1000);
      await db.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Ya has combatido contra este jefe recientemente. Podrás volver a intentarlo <t:"+timestamp+":R>.",ephemeral:true});
      return;
    }
    const now=Date.now(),updatedAt=new Date(player.energy_updated_at).getTime();
    const recovered=Math.min(Number(player.max_energy),Number(player.energy)+Math.max(0,Math.floor((now-updatedAt)/300000)));
    const energyTimestamp=recovered>=Number(player.max_energy)?new Date(now):new Date(updatedAt+Math.max(0,Math.floor((now-updatedAt)/300000))*300000);
    if(recovered<Number(boss.energy_cost)){
      await db.query("UPDATE economy_profiles SET energy=$2,energy_updated_at=$3 WHERE user_id=$1",[userId,recovered,energyTimestamp]);
      await db.query("COMMIT");
      await replyEmbed(interaction, {content:"No tienes energía suficiente. Tienes **"+recovered+"/"+player.max_energy+"** y necesitas **"+boss.energy_cost+"**.",ephemeral:true});
      return;
    }
    let bossHp=Number(boss.max_hp),playerHp=100+level*12,rounds=0;
    const combat=[];
    while(bossHp>0&&playerHp>0&&rounds<12){
      rounds++;
      const damage=randomInt(10,18)+level*4;
      bossHp=Math.max(0,bossHp-damage);
      combat.push("Ronda "+rounds+": infliges "+damage+" de daño.");
      if(bossHp<=0)break;
      const incoming=randomInt(Number(boss.attack_min),Number(boss.attack_max));
      playerHp=Math.max(0,playerHp-incoming);
      combat.push("**"+boss.name+"** te causa "+incoming+" de daño.");
    }
    const victory=bossHp<=0&&playerHp>0;
    const xpGain=victory?Number(boss.reward_xp):Math.max(1,Math.floor(Number(boss.reward_xp)*0.2));
    const coins=victory?Number(boss.reward_coins):0;
    const newXp=Number(player.xp)+xpGain;
    if(!Number.isSafeInteger(newXp))throw new Error("La experiencia supera el límite numérico seguro.");
    const newLevel=Math.max(1,Math.floor(Math.sqrt(newXp/100))+1);
    const energyAfter=recovered-Number(boss.energy_cost);
    const fightInsert=await db.query("INSERT INTO economy_boss_fights(interaction_id,user_id,boss_key,victory,rounds,reward_coins,reward_xp) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(interaction_id) DO NOTHING RETURNING interaction_id",[interaction.id,userId,bossKey,victory,rounds,coins,xpGain]);
    if(!fightInsert.rowCount)throw new Error("La interacción de combate ya fue procesada.");
    await db.query("UPDATE economy_profiles SET xp=$2,level=$3,energy=$4,energy_updated_at=$5,updated_at=NOW() WHERE user_id=$1",[userId,newXp,newLevel,energyAfter,energyTimestamp]);
    await db.query("UPDATE economy_global_cooldowns SET last_used_at=NOW(),expires_at=NOW()+($3::int*INTERVAL '1 second') WHERE user_id=$1 AND activity_key=$2",[userId,cooldownKey,Number(boss.cooldown_seconds)]);
    let balanceAfter=null;
    if(coins>0){
      await db.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
      const wallet=await db.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[userId]);
      balanceAfter=Number(wallet.rows[0].balance)+coins;
      if(!Number.isSafeInteger(balanceAfter))throw new Error("La recompensa supera el límite seguro del monedero.");
      await db.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",[userId,balanceAfter,coins]);
      await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'boss_reward',$4,$5,$6::jsonb)",[userId,coins,balanceAfter,interaction.guildId,"boss:"+interaction.id,JSON.stringify({bossKey,victory,rounds})]);
    }
    let loot=[];
    if(victory){
      for(const reward of boss.reward_items||[]){
        const quantity=Number(reward.quantity);
        await db.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[userId,reward.item_key,quantity]);
        const item=await db.query("SELECT name FROM economy_items WHERE item_key=$1",[reward.item_key]);
        loot.push(quantity+" × "+(item.rows[0]?.name||reward.item_key));
      }
    }
    await db.query("COMMIT");
    outcome={bossName:boss.name,victory,rounds,playerHp,bossHp,xpGain,coins,loot,balanceAfter,level:newLevel,levelUp:newLevel>level,energyAfter,maxEnergy:Number(player.max_energy),combat};
  }catch(error){
    await db.query("ROLLBACK").catch(()=>{});
    console.error("[JEFES RPG] Error en combate:",error);
    await replyEmbed(interaction, {content:"No se pudo completar el combate. No se ha aplicado ninguna recompensa.",ephemeral:true}).catch(()=>{});
    return;
  }finally{db.release();}
  await recordWeeklyMissionProgress({guildId:interaction.guildId,userId,type:"hunting",amount:1});
  const embed=new EmbedBuilder().setColor(outcome.victory?0x57f287:0xed4245)
    .setTitle((outcome.victory?"🏆 ¡Jefe derrotado! ":"💥 Has sido derrotado · ")+outcome.bossName)
    .setDescription(outcome.combat.join("\n").slice(0,3500))
    .addFields(
      {name:"Resultado",value:outcome.victory?"Victoria":"Derrota",inline:true},
      {name:"Rondas",value:String(outcome.rounds),inline:true},
      {name:"Tu vida restante",value:String(outcome.playerHp),inline:true},
      {name:"Vida del jefe",value:String(outcome.bossHp),inline:true},
      {name:"Experiencia",value:"+"+outcome.xpGain+" XP"+(outcome.levelUp?" · ¡Subiste de nivel!":""),inline:true},
      {name:"Energía",value:outcome.energyAfter+"/"+outcome.maxEnergy,inline:true},
      ...(outcome.victory?[{name:"Monedas",value:"+"+outcome.coins.toLocaleString("es-ES")+" 🪙\nSaldo: "+outcome.balanceAfter.toLocaleString("es-ES"),inline:true},{name:"Botín",value:outcome.loot.join("\n")||"Sin objetos adicionales.",inline:true}]:[{name:"Recompensa",value:"Has recibido una pequeña cantidad de XP por el esfuerzo.",inline:true}])
    ).setFooter({text:"Los jefes, cooldowns y recompensas usan tu progreso global entre servidores."});
  await replyEmbed(interaction, {embeds:[embed]});
}

export async function handleEconomyRpgBossInteraction(interaction) {
  if(interaction.isAutocomplete()){
    if(interaction.commandName==="boss")await autocompleteBosses(interaction);
    return;
  }
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="boss")return;
  try{
    const sub=interaction.options.getSubcommand();
    if(sub==="list")await listBosses(interaction);
    else if(sub==="fight")await fightBoss(interaction);
  }catch(error){
    console.error("[JEFES RPG] Error:",error);
    await replyEmbed(interaction, {content:"No se pudo procesar el comando de jefes RPG.",ephemeral:true}).catch(()=>{});
  }
}

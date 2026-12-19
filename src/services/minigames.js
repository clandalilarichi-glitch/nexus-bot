import { randomInt } from "node:crypto";
import {
  ActionRowBuilder,ButtonBuilder,ButtonStyle,EmbedBuilder,PermissionFlagsBits,
  SlashCommandBuilder,StringSelectMenuBuilder
} from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";
import { getGlobalEconomyWallet } from "../database/economy-rpg.js";

const COLOR=0x5865f2;
const ALERT=0xed4245;
const configs=new Map();
let processingMinigameExpirations=false;
const RPS_CHOICES=["piedra","papel","tijera"];
const TRIVIA=[
  {question:"¿Qué planeta es conocido como el planeta rojo?",options:["Venus","Marte","Júpiter","Mercurio"],answer:1},
  {question:"¿Cuántos lados tiene un hexágono?",options:["Cinco","Seis","Siete","Ocho"],answer:1},
  {question:"¿Cuál es el océano más grande?",options:["Atlántico","Índico","Pacífico","Ártico"],answer:2},
  {question:"¿Qué gas absorben principalmente las plantas durante la fotosíntesis?",options:["Oxígeno","Nitrógeno","Dióxido de carbono","Hidrógeno"],answer:2},
  {question:"¿Cuánto es 9 × 8?",options:["64","72","81","89"],answer:1},
  {question:"¿En qué continente está Egipto?",options:["Asia","Europa","África","Oceanía"],answer:2},
  {question:"¿Cuál es el símbolo químico del oro?",options:["Ag","Au","Fe","O"],answer:1},
  {question:"¿Cuántos minutos tiene una hora?",options:["50","60","70","100"],answer:1}
];

export const minigamesCommandDefinitions=[
  new SlashCommandBuilder()
    .setName("minijuego")
    .setDescription("Juega, gana monedas y consigue XP.")
    .addSubcommand(sub=>sub.setName("jugar").setDescription("Inicia un minijuego.")
      .addStringOption(option=>option.setName("juego").setDescription("Elige el minijuego.")
        .setRequired(true)
        .addChoices(
          {name:"Dados",value:"dice"},
          {name:"Piedra, papel o tijera",value:"rps"},
          {name:"Adivina el número",value:"guess"},
          {name:"Trivia (PREMIUM)",value:"trivia"},
          {name:"Cálculo rápido (PREMIUM)",value:"calculation"}
        )))
    .addSubcommand(sub=>sub.setName("top").setDescription("Muestra el ranking de recompensas de minijuegos."))
    .addSubcommand(sub=>sub.setName("estadisticas").setDescription("Consulta tus estadísticas de minijuegos."))
    .toJSON()
];

function makeEmbed(title,description,color=COLOR){
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({text:"NEXUS BOT · Minijuegos"}).setTimestamp();
}
function validId(value){return typeof value==="string"&&/^\d{17,20}$/.test(value);}
function clamp(value,min,max,fallback){return Number.isInteger(value)?Math.min(max,Math.max(min,value)):fallback;}
export function setMinigamesConfig(guildId,config,updatedAt){
  if(!validId(guildId))return false;
  const timestamp=new Date(updatedAt).getTime();
  if(!Number.isFinite(timestamp))return false;
  const previous=configs.get(guildId);
  if(previous&&previous.updatedAt>=timestamp)return false;
  const value=config&&typeof config==="object"?config:{};
  const free=value.free_rewards&&typeof value.free_rewards==="object"?value.free_rewards:{};
  const premium=value.premium_options&&typeof value.premium_options==="object"?value.premium_options:{};
  configs.set(guildId,{
    updatedAt:timestamp,
    enabled:value.enabled===true,
    channelId:validId(value.channel_id)?value.channel_id:null,
    freeRewards:{
      winCoins:clamp(free.win_coins,0,200,20),
      winXp:clamp(free.win_xp,0,100,10),
      drawCoins:clamp(free.draw_coins,0,50,5),
      drawXp:clamp(free.draw_xp,0,25,2)
    },
    premium:{
      cooldownSeconds:clamp(premium.cooldown_seconds,10,120,20),
      dailyLimit:clamp(premium.daily_limit,10,100,30),
      winCoins:clamp(premium.win_coins,0,500,35),
      winXp:clamp(premium.win_xp,0,200,15),
      drawCoins:clamp(premium.draw_coins,0,100,10),
      drawXp:clamp(premium.draw_xp,0,50,5)
    }
  });
  return true;
}
async function hasPermanentPremium(guildId){
  const settings=await getGuildSettings(guildId).catch(()=>null);
  return settings?.premium_status==="premium_permanent";
}
function shuffle(values){
  const result=[...values];
  for(let index=result.length-1;index>0;index-=1){
    const target=randomInt(0,index+1);
    [result[index],result[target]]=[result[target],result[index]];
  }
  return result;
}
function makeCalculation(){
  const operation=randomInt(0,2)===0?"+":"×";
  const a=randomInt(3,21),b=randomInt(2,13);
  const answer=operation==="+"?a+b:a*b;
  const candidates=new Set([answer]);
  while(candidates.size<4){
    const offset=randomInt(-12,13);
    const candidate=Math.max(1,answer+offset);
    candidates.add(candidate);
  }
  const options=shuffle([...candidates]);
  return {question:"¿Cuánto es **"+a+" "+operation+" "+b+"**?",options:options.map(String),answer:options.indexOf(answer)};
}
function buildPromptEmbed(session){
  const expires=Math.floor(new Date(session.expires_at).getTime()/1000);
  const title={rps:"✊ Piedra, papel o tijera",guess:"🔢 Adivina el número",trivia:"🧠 Trivia",calculation:"⚡ Cálculo rápido"}[session.game_type]||"🎮 Minijuego";
  let description="";
  if(session.game_type==="rps")description="Elige piedra, papel o tijera para enfrentarte al bot.\n\nTienes hasta <t:"+expires+":R> para jugar.";
  if(session.game_type==="guess")description="Adivina el número secreto entre **1 y 10**.\n\nTienes un intento. Elige una opción antes de <t:"+expires+":R>.";
  if(session.game_type==="trivia")description="**"+session.payload.question+"**\n\nElige la respuesta correcta antes de <t:"+expires+":R>.";
  if(session.game_type==="calculation")description=session.payload.question+"\n\nSelecciona el resultado correcto antes de <t:"+expires+":R>.";
  return makeEmbed(title,description);
}
function buildComponents(session){
  if(session.game_type==="rps"){
    return [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("nexus_minigame_rps:"+session.id+":piedra").setLabel("🪨 Piedra").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("nexus_minigame_rps:"+session.id+":papel").setLabel("📄 Papel").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("nexus_minigame_rps:"+session.id+":tijera").setLabel("✂️ Tijera").setStyle(ButtonStyle.Secondary)
    )];
  }
  let options=[];
  if(session.game_type==="guess")options=Array.from({length:10},(_,index)=>({label:String(index+1),value:String(index+1)}));
  if(session.game_type==="trivia"||session.game_type==="calculation")options=session.payload.options.map((label,index)=>({label:String(label).slice(0,100),value:String(index)}));
  const menu=new StringSelectMenuBuilder().setCustomId("nexus_minigame_answer:"+session.id).setPlaceholder("Selecciona tu respuesta").setMinValues(1).setMaxValues(1).addOptions(options);
  return [new ActionRowBuilder().addComponents(menu)];
}
async function addEvent(sessionId,actorId,eventType,details={}){
  await pool.query("INSERT INTO minigame_events(session_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",[sessionId,actorId||null,eventType,JSON.stringify(details)]);
}
async function getSession(guildId,id){
  if(!/^\d{1,20}$/.test(id||""))return null;
  const result=await pool.query("SELECT * FROM minigame_sessions WHERE guild_id=$1 AND id=$2",[guildId,id]);
  return result.rows[0]||null;
}
function getRewards(outcome,premium,config){
  const rewards=premium?config.premium:config.freeRewards;
  if(outcome==="win")return {coins:rewards.winCoins,xp:rewards.winXp};
  if(outcome==="draw")return {coins:rewards.drawCoins,xp:rewards.drawXp};
  return {coins:0,xp:0};
}
function getSessionRewards(session,outcome,premium,config){
  const snapshot=session.payload?.rewardConfig;
  const rewardConfig=snapshot&&typeof snapshot==="object"?snapshot:(premium?config.premium:config.freeRewards);
  if(outcome==="win")return {coins:clamp(rewardConfig.winCoins,0,500,0),xp:clamp(rewardConfig.winXp,0,200,0)};
  if(outcome==="draw")return {coins:clamp(rewardConfig.drawCoins,0,100,0),xp:clamp(rewardConfig.drawXp,0,50,0)};
  return {coins:0,xp:0};
}
async function finalizeSession(sessionId,outcome,details,rewards){
  const initial=await pool.query("SELECT user_id FROM minigame_sessions WHERE id=$1",[sessionId]);
  if(!initial.rowCount)return {success:false,reason:"not_found"};
  await getGlobalEconomyWallet(initial.rows[0].user_id);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query("SELECT * FROM minigame_sessions WHERE id=$1 FOR UPDATE",[sessionId]);
    const session=result.rows[0];
    if(!session){await client.query("ROLLBACK");return {success:false,reason:"not_found"};}
    if(session.status!=="active"){await client.query("COMMIT");return {success:false,reason:"already_finished"};}
    if(new Date(session.expires_at).getTime()<=Date.now()){
      await client.query("UPDATE minigame_sessions SET status='expired',completed_at=NOW() WHERE id=$1",[sessionId]);
      await client.query("INSERT INTO minigame_events(session_id,event_type,details) VALUES($1,'expired','{}'::jsonb)",[sessionId]);
      await client.query("COMMIT");
      return {success:false,reason:"expired"};
    }
    const coins=clamp(rewards.coins,0,500,0),xp=clamp(rewards.xp,0,200,0);
    const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[session.user_id]);
    let balance=Number(wallet.rows[0]?.balance||0);
    if(coins>0){
      const current=balance;
      const next=current+coins;
      if(!Number.isSafeInteger(next))throw new Error("El saldo resultante no es un entero seguro.");
      await client.query(
        "INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'minigame_reward',$4,$5,$6::jsonb)",
        [session.user_id,coins,next,session.guild_id,"minigame:"+session.id,JSON.stringify({game:session.game_type,sessionId:session.id})]
      );
      await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",[session.user_id,next,coins]);
      balance=next;
    }
    if(xp>0)await client.query(
      "UPDATE economy_profiles SET xp=xp+$2,level=GREATEST(1,FLOOR(SQRT((xp+$2)::numeric/100)::numeric)::integer+1),updated_at=NOW() WHERE user_id=$1",
      [session.user_id,xp]
    );
    const storedResult={outcome,details};
    await client.query("UPDATE minigame_sessions SET status='completed',result=$2::jsonb,reward_coins=$3,reward_xp=$4,completed_at=NOW() WHERE id=$1",[session.id,JSON.stringify(storedResult),coins,xp]);
    await client.query("INSERT INTO minigame_events(session_id,actor_id,event_type,details) VALUES($1,$2,'completed',$3::jsonb)",[session.id,session.user_id,JSON.stringify({outcome,coins,xp})]);
    await client.query("COMMIT");
    return {success:true,session:{...session,status:"completed",result:storedResult,reward_coins:coins,reward_xp:xp},coins,xp,balance};
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
}
function outcomeLabel(outcome){
  return ({win:"🏆 ¡Has ganado!",draw:"🤝 ¡Empate!",loss:"Esta vez gana el bot."})[outcome]||"Partida terminada.";
}
function buildResultEmbed(session,outcome,details,rewards,balance=null){
  const rewardText=rewards.coins||rewards.xp?"\n**Recompensa:** "+rewards.coins+" 🪙 · "+rewards.xp+" XP":"\n**Recompensa:** sin recompensa esta vez.";
  const balanceText=balance===null?"":"\n**Saldo global:** "+Number(balance).toLocaleString("es-ES")+" 🪙";
  return makeEmbed("🎮 "+({dice:"Duelo de dados",rps:"Piedra, papel o tijera",guess:"Adivina el número",trivia:"Trivia",calculation:"Cálculo rápido"}[session.game_type]||"Minijuego")+" · #"+session.id,
    outcomeLabel(outcome)+"\n"+details+rewardText+balanceText,
    outcome==="win"?0x57f287:outcome==="draw"?0xf1c40f:COLOR
  );
}
async function createSession(interaction,gameType,payload){
  const result=await pool.query(
    "INSERT INTO minigame_sessions(guild_id,user_id,game_type,payload,expires_at) VALUES($1,$2,$3,$4::jsonb,NOW()+INTERVAL '2 minutes') RETURNING *",
    [interaction.guildId,interaction.user.id,gameType,JSON.stringify(payload)]
  );
  const session=result.rows[0];
  try{
    await addEvent(session.id,interaction.user.id,"created",{gameType});
    return session;
  }catch(error){
    await pool.query("DELETE FROM minigame_sessions WHERE id=$1",[session.id]).catch(()=>{});
    throw error;
  }
}
async function createGame(interaction,config,premium,gameType){
  await interaction.deferReply({ephemeral:true});
  if(!config.enabled)return interaction.editReply({embeds:[makeEmbed("Módulo desactivado","Activa Minijuegos desde NEXUS CONTROL.",ALERT)]});
  if(!config.channelId)return interaction.editReply({embeds:[makeEmbed("Canal sin configurar","Selecciona un canal para jugar desde NEXUS CONTROL.",ALERT)]});
  if(interaction.channelId!==config.channelId)return interaction.editReply({embeds:[makeEmbed("Canal incorrecto","Los minijuegos están disponibles en <#"+config.channelId+">.",ALERT)]});
  const botMember=interaction.guild.members.me;
  if(!interaction.channel?.isTextBased()||!botMember||!interaction.channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel)||!interaction.channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)||!interaction.channel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks))return interaction.editReply({embeds:[makeEmbed("Permisos insuficientes","El bot necesita ver el canal y enviar mensajes con embeds para iniciar partidas.",ALERT)]});
  if(["trivia","calculation"].includes(gameType)&&!premium)return interaction.editReply({embeds:[makeEmbed("Función PREMIUM","Este minijuego requiere NEXUS BOT PREMIUM.",ALERT)]});
  const cooldown=premium?config.premium.cooldownSeconds:30;
  const dailyLimit=premium?config.premium.dailyLimit:10;
  const active=await pool.query("SELECT id FROM minigame_sessions WHERE guild_id=$1 AND user_id=$2 AND status='active' LIMIT 1",[interaction.guildId,interaction.user.id]);
  if(active.rowCount)return interaction.editReply({embeds:[makeEmbed("Partida en curso","Termina la partida **#"+active.rows[0].id+"** antes de iniciar otra.",ALERT)]});
  const latest=await pool.query("SELECT created_at FROM minigame_sessions WHERE guild_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 1",[interaction.guildId,interaction.user.id]);
  if(latest.rowCount){
    const remaining=cooldown*1000-(Date.now()-new Date(latest.rows[0].created_at).getTime());
    if(remaining>0)return interaction.editReply({embeds:[makeEmbed("Tiempo de espera","Espera **"+Math.ceil(remaining/1000)+" segundos** antes de jugar otra vez.",ALERT)]});
  }
  const daily=await pool.query("SELECT COUNT(*)::int AS total FROM minigame_sessions WHERE guild_id=$1 AND user_id=$2 AND created_at >= (date_trunc('day',NOW() AT TIME ZONE 'Europe/Madrid') AT TIME ZONE 'Europe/Madrid')",[interaction.guildId,interaction.user.id]);
  if(daily.rows[0]?.total>=dailyLimit)return interaction.editReply({embeds:[makeEmbed("Límite diario alcanzado","Has llegado al límite de **"+dailyLimit+" partidas** de hoy.",ALERT)]});
  let payload={};
  if(gameType==="rps")payload.botChoice=RPS_CHOICES[randomInt(0,RPS_CHOICES.length)];
  if(gameType==="guess")payload.target=randomInt(1,11);
  if(gameType==="trivia"){
    const question=TRIVIA[randomInt(0,TRIVIA.length)];
    payload={question:question.question,options:question.options,answer:question.answer};
  }
  if(gameType==="calculation")payload=makeCalculation();
  payload.rewardConfig={...(premium?config.premium:config.freeRewards)};
  let session;
  let postedMessage=null;
  let messageLinked=false;
  try{
    session=await createSession(interaction,gameType,payload);
    if(gameType==="dice"){
      const userRoll=randomInt(1,7),botRoll=randomInt(1,7);
      const outcome=userRoll>botRoll?"win":userRoll===botRoll?"draw":"loss";
      const rewards=getSessionRewards(session,outcome,premium,config);
      postedMessage=await interaction.channel.send({embeds:[makeEmbed("🎲 Duelo de dados · #"+session.id,"Preparando el resultado…")]});
      await pool.query("UPDATE minigame_sessions SET channel_id=$2,message_id=$3 WHERE id=$1",[session.id,interaction.channelId,postedMessage.id]);
      messageLinked=true;
      const finalized=await finalizeSession(session.id,outcome,"Tu dado: **"+userRoll+"** · Dado del bot: **"+botRoll+"**",rewards);
      if(finalized.success)await postedMessage.edit({embeds:[buildResultEmbed(finalized.session,outcome,"Tu dado: **"+userRoll+"** · Dado del bot: **"+botRoll+"**",rewards,finalized.balance)]});
      await interaction.editReply({embeds:[makeEmbed("Partida terminada","Tu resultado de dados se ha publicado en <#"+interaction.channelId+">.")]});
      return;
    }
    postedMessage=await interaction.channel.send({embeds:[buildPromptEmbed(session)],components:buildComponents(session),allowedMentions:{parse:[]}});
    await pool.query("UPDATE minigame_sessions SET channel_id=$2,message_id=$3 WHERE id=$1",[session.id,interaction.channelId,postedMessage.id]);
    messageLinked=true;
    await interaction.editReply({embeds:[makeEmbed("Partida iniciada","Tu partida **#"+session.id+"** está en <#"+interaction.channelId+">. Responde desde el mensaje del juego.")]});
  }catch(error){
    if(session&&!messageLinked){
      if(postedMessage)await postedMessage.delete().catch(()=>{});
      await pool.query("DELETE FROM minigame_sessions WHERE id=$1 AND status='active'",[session.id]).catch(()=>{});
    }
    throw error;
  }
}
function resolveRps(userChoice,botChoice){
  if(userChoice===botChoice)return"draw";
  if((userChoice==="piedra"&&botChoice==="tijera")||(userChoice==="papel"&&botChoice==="piedra")||(userChoice==="tijera"&&botChoice==="papel"))return"win";
  return"loss";
}
async function handleGameAnswer(interaction,gameType){
  const parts=interaction.customId.split(":");
  const sessionId=parts[1];
  const session=await getSession(interaction.guildId,sessionId);
  if(!session)return interaction.reply({embeds:[makeEmbed("Partida no encontrada","No existe esa partida.",ALERT)],ephemeral:true});
  if(session.user_id!==interaction.user.id)return interaction.reply({embeds:[makeEmbed("Esta partida no es tuya","Solo quien inició la partida puede responder.",ALERT)],ephemeral:true});
  if(session.status!=="active")return interaction.reply({embeds:[makeEmbed("Partida finalizada","Esta partida ya se ha completado.",ALERT)],ephemeral:true});
  if(session.game_type!==gameType)return interaction.reply({embeds:[makeEmbed("Respuesta no válida","La respuesta no corresponde a esta partida.",ALERT)],ephemeral:true});
  let outcome="loss",details="";
  if(gameType==="rps"){
    const userChoice=parts[2];
    if(!RPS_CHOICES.includes(userChoice))return interaction.reply({embeds:[makeEmbed("Opción no válida","Elige piedra, papel o tijera.",ALERT)],ephemeral:true});
    const botChoice=session.payload.botChoice;
    outcome=resolveRps(userChoice,botChoice);
    details="Tu elección: **"+userChoice+"** · Elección del bot: **"+botChoice+"**.";
  }else{
    const selected=interaction.values?.[0];
    if(gameType==="guess"){
      const guess=Number(selected);
      if(!Number.isInteger(guess)||guess<1||guess>10)return interaction.reply({embeds:[makeEmbed("Respuesta no válida","Elige un número del 1 al 10.",ALERT)],ephemeral:true});
      outcome=guess===Number(session.payload.target)?"win":"loss";
      details="Tu número: **"+guess+"** · Número secreto: **"+session.payload.target+"**.";
    }else if(gameType==="trivia"){
      const answer=Number(selected);
      if(!Number.isInteger(answer)||answer<0||answer>=session.payload.options.length)return interaction.reply({embeds:[makeEmbed("Respuesta no válida","Selecciona una de las respuestas.",ALERT)],ephemeral:true});
      outcome=answer===Number(session.payload.answer)?"win":"loss";
      details="Tu respuesta: **"+session.payload.options[answer]+"** · Correcta: **"+session.payload.options[session.payload.answer]+"**.";
    }else if(gameType==="calculation"){
      const answer=Number(selected);
      if(!Number.isInteger(answer)||answer<0||answer>=session.payload.options.length)return interaction.reply({embeds:[makeEmbed("Respuesta no válida","Selecciona uno de los resultados.",ALERT)],ephemeral:true});
      outcome=answer===Number(session.payload.answer)?"win":"loss";
      details="Tu respuesta: **"+session.payload.options[answer]+"** · Correcta: **"+session.payload.options[session.payload.answer]+"**.";
    }
  }
  await interaction.deferUpdate();
  const config=configs.get(interaction.guildId)||{freeRewards:{winCoins:20,winXp:10,drawCoins:5,drawXp:2},premium:{winCoins:35,winXp:15,drawCoins:10,drawXp:5}};
  const premium=await hasPermanentPremium(interaction.guildId).catch(()=>false);
  const rewards=getSessionRewards(session,outcome,premium,config);
  const finalized=await finalizeSession(session.id,outcome,details,rewards);
  if(!finalized.success){
    const latest=await getSession(interaction.guildId,session.id);
    if(latest?.status==="completed"){
      const saved=latest.result&&typeof latest.result==="object"?latest.result:{};
      const savedRewards={coins:Number(latest.reward_coins||0),xp:Number(latest.reward_xp||0)};
      await interaction.message.edit({embeds:[buildResultEmbed(latest,saved.outcome||"loss",saved.details||"Resultado registrado.",savedRewards)],components:[]}).catch(()=>{});
      return interaction.followUp({embeds:[makeEmbed("Partida ya procesada","Esta partida ya se había completado y sus recompensas están registradas.")],ephemeral:true});
    }
    const message=latest?.status==="expired"||finalized.reason==="expired"?"La partida ha caducado.":"Esta partida ya ha sido procesada.";
    await interaction.message.edit({embeds:[makeEmbed("Partida finalizada",message,ALERT)],components:[]}).catch(()=>{});
    return interaction.followUp({embeds:[makeEmbed("Partida finalizada",message,ALERT)],ephemeral:true});
  }
  await interaction.message.edit({embeds:[buildResultEmbed(finalized.session,outcome,details,rewards,finalized.balance)],components:[]}).catch(()=>{});
  return interaction.followUp({embeds:[makeEmbed("Resultado",outcomeLabel(outcome)+"\nHas ganado **"+finalized.coins+" 🪙** y **"+finalized.xp+" XP**.")],ephemeral:true});
}
async function expireSession(client,session){
  const updated=await pool.query("UPDATE minigame_sessions SET status='expired',completed_at=NOW() WHERE id=$1 AND status='active' RETURNING *",[session.id]);
  if(!updated.rowCount)return false;
  await addEvent(session.id,null,"expired",{});
  const guild=client.guilds.cache.get(session.guild_id);
  const channel=guild?await guild.channels.fetch(session.channel_id).catch(()=>null):null;
  if(channel?.isTextBased()&&session.message_id){
    const message=await channel.messages.fetch(session.message_id).catch(()=>null);
    if(message)await message.edit({embeds:[makeEmbed("⏰ Partida caducada","No se recibió una respuesta a tiempo. No se han entregado recompensas.",ALERT)],components:[]}).catch(()=>{});
  }
  return true;
}
export async function processMinigameExpirations(client){
  if(processingMinigameExpirations)return 0;
  processingMinigameExpirations=true;
  try{
    const due=await pool.query("SELECT * FROM minigame_sessions WHERE status='active' AND expires_at<=NOW() ORDER BY expires_at LIMIT 100");
    for(const session of due.rows)await expireSession(client,session);
    return due.rowCount;
  }finally{processingMinigameExpirations=false;}
}

async function showTop(interaction){
  const result=await pool.query(
    "SELECT user_id,COUNT(*)::int AS games,SUM(reward_coins)::bigint AS coins,SUM(reward_xp)::bigint AS xp FROM minigame_sessions WHERE guild_id=$1 AND status='completed' GROUP BY user_id ORDER BY coins DESC,xp DESC,games DESC LIMIT 10",
    [interaction.guildId]
  );
  const description=result.rows.map((row,index)=>(index+1)+". <@"+row.user_id+"> · **"+Number(row.coins).toLocaleString("es-ES")+" 🪙** · "+Number(row.xp)+" XP · "+row.games+" partidas").join("\n")||"Todavía no hay resultados.";
  return interaction.reply({embeds:[makeEmbed("🏆 Ranking de Minijuegos",description)],allowedMentions:{parse:[]}});
}
async function showStats(interaction){
  const result=await pool.query(
    "SELECT COUNT(*)::int AS games,COUNT(*) FILTER(WHERE result->>'outcome'='win')::int AS wins,COUNT(*) FILTER(WHERE result->>'outcome'='draw')::int AS draws,SUM(reward_coins)::bigint AS coins,SUM(reward_xp)::bigint AS xp FROM minigame_sessions WHERE guild_id=$1 AND user_id=$2 AND status='completed'",
    [interaction.guildId,interaction.user.id]
  );
  const row=result.rows[0]||{};
  let description="**Partidas:** "+(row.games||0)+"\n**Victorias:** "+(row.wins||0)+"\n**Empates:** "+(row.draws||0)+"\n**Monedas ganadas:** "+Number(row.coins||0).toLocaleString("es-ES")+" 🪙\n**XP ganada:** "+Number(row.xp||0);
  if(await hasPermanentPremium(interaction.guildId)){
    const breakdown=await pool.query("SELECT game_type,COUNT(*)::int AS games,SUM(reward_coins)::bigint AS coins FROM minigame_sessions WHERE guild_id=$1 AND user_id=$2 AND status='completed' GROUP BY game_type ORDER BY games DESC",[interaction.guildId,interaction.user.id]);
    const labels={dice:"Dados",rps:"Piedra, papel o tijera",guess:"Adivina el número",trivia:"Trivia",calculation:"Cálculo rápido"};
    description+="\\n\\n**Desglose PREMIUM**\\n"+breakdown.rows.map(item=>(labels[item.game_type]||item.game_type)+": "+item.games+" partidas · "+Number(item.coins||0).toLocaleString("es-ES")+" 🪙").join("\\n");
  }
  return interaction.reply({embeds:[makeEmbed("📈 Tus estadísticas de Minijuegos",description)],ephemeral:true});
}
export async function handleMinigamesInteraction(interaction){
  const isCommand=interaction.isChatInputCommand()&&interaction.commandName==="minijuego";
  const isRps=interaction.isButton()&&interaction.customId.startsWith("nexus_minigame_rps:");
  const isAnswer=interaction.isStringSelectMenu()&&interaction.customId.startsWith("nexus_minigame_answer:");
  if(!isCommand&&!isRps&&!isAnswer)return;
  if(!interaction.guildId)return interaction.reply({embeds:[makeEmbed("Servidor requerido","Los minijuegos solo están disponibles en servidores.",ALERT)],ephemeral:true});
  try{
    if(isRps)return await handleGameAnswer(interaction,"rps");
    if(isAnswer){
      const sessionId=interaction.customId.split(":")[1];
      const session=await getSession(interaction.guildId,sessionId);
      if(!session)return interaction.reply({embeds:[makeEmbed("Partida no encontrada","No existe esa partida.",ALERT)],ephemeral:true});
      return await handleGameAnswer(interaction,session.game_type);
    }
    const subcommand=interaction.options.getSubcommand();
    if(subcommand==="top")return await showTop(interaction);
    if(subcommand==="estadisticas")return await showStats(interaction);
    const config=configs.get(interaction.guildId)||{enabled:false,channelId:null,freeRewards:{winCoins:20,winXp:10,drawCoins:5,drawXp:2},premium:{cooldownSeconds:20,dailyLimit:30,winCoins:35,winXp:15,drawCoins:10,drawXp:5}};
    const premium=await hasPermanentPremium(interaction.guildId).catch(()=>false);
    return await createGame(interaction,config,premium,interaction.options.getString("juego",true));
  }catch(error){
    console.error("[MINIJUEGOS] Error procesando interacción:",error);
    const payload={embeds:[makeEmbed("Error de Minijuegos","No se pudo completar la partida. Inténtalo de nuevo.",ALERT)],ephemeral:true};
    if(interaction.deferred||interaction.replied)await interaction.followUp(payload).catch(()=>{});
    else await interaction.reply(payload).catch(()=>{});
  }
}

import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  PermissionFlagsBits, SlashCommandBuilder
} from "discord.js";
import { pool } from "../database/database.js";

const DEFAULT = {
  enabled:false,
  registration_channel_id:null,
  announcement_channel_id:null,
  staff_role_ids:[],
  premium_options:{round_robin:false,expanded_capacity:false,automatic_reminders:false,advanced_statistics:false}
};

export const tournamentsCommandDefinitions = [
  new SlashCommandBuilder().setName("torneos").setDescription("Organiza competiciones y consulta sus resultados.")
    .addSubcommand(s=>s.setName("crear").setDescription("Crear un torneo nuevo.")
      .addStringOption(o=>o.setName("nombre").setDescription("Nombre del torneo.").setRequired(true).setMaxLength(120))
      .addStringOption(o=>o.setName("formato").setDescription("Formato de competición.").setRequired(true)
        .addChoices({name:"Eliminación directa · FREE",value:"single_elimination"},{name:"Todos contra todos · PREMIUM",value:"round_robin"}))
      .addIntegerOption(o=>o.setName("participantes").setDescription("Límite de participantes (2–64).").setMinValue(2).setMaxValue(64).setRequired(true))
      .addStringOption(o=>o.setName("juego").setDescription("Juego o disciplina.").setMaxLength(80).setRequired(false))
      .addStringOption(o=>o.setName("premio").setDescription("Premio o reconocimiento.").setMaxLength(500).setRequired(false))
      .addStringOption(o=>o.setName("descripcion").setDescription("Detalles y reglas.").setMaxLength(1000).setRequired(false)))
    .addSubcommand(s=>s.setName("listar").setDescription("Ver torneos abiertos y en curso."))
    .addSubcommand(s=>s.setName("unirse").setDescription("Inscribirte en un torneo.")
      .addIntegerOption(o=>o.setName("id").setDescription("ID del torneo.").setMinValue(1).setRequired(true)))
    .addSubcommand(s=>s.setName("salir").setDescription("Retirar tu inscripción antes del inicio.")
      .addIntegerOption(o=>o.setName("id").setDescription("ID del torneo.").setMinValue(1).setRequired(true)))
    .addSubcommand(s=>s.setName("iniciar").setDescription("Cerrar inscripciones y generar el cuadro.")
      .addIntegerOption(o=>o.setName("id").setDescription("ID del torneo.").setMinValue(1).setRequired(true)))
    .addSubcommand(s=>s.setName("cuadro").setDescription("Consultar emparejamientos y resultados.")
      .addIntegerOption(o=>o.setName("id").setDescription("ID del torneo.").setMinValue(1).setRequired(true)))
    .addSubcommand(s=>s.setName("resultado").setDescription("Enviar el resultado de tu enfrentamiento.")
      .addIntegerOption(o=>o.setName("partido").setDescription("ID del partido.").setMinValue(1).setRequired(true))
      .addIntegerOption(o=>o.setName("marcador_a").setDescription("Puntuación del primer participante.").setMinValue(0).setMaxValue(10000).setRequired(true))
      .addIntegerOption(o=>o.setName("marcador_b").setDescription("Puntuación del segundo participante.").setMinValue(0).setMaxValue(10000).setRequired(true)))
    .addSubcommand(s=>s.setName("confirmar").setDescription("Confirmar el resultado enviado por tu rival.")
      .addIntegerOption(o=>o.setName("partido").setDescription("ID del partido.").setMinValue(1).setRequired(true)))
    .addSubcommand(s=>s.setName("cancelar").setDescription("Cancelar un torneo.")
      .addIntegerOption(o=>o.setName("id").setDescription("ID del torneo.").setMinValue(1).setRequired(true))
      .addStringOption(o=>o.setName("motivo").setDescription("Motivo de cancelación.").setRequired(true).setMaxLength(500)))
    .toJSON()
];

function color(value) { return Number(value) || 0x397de8; }
function formatName(value) { return value === "round_robin" ? "Todos contra todos" : "Eliminación directa"; }
function isValidId(value) { return /^\d{17,20}$/.test(String(value || "")); }

async function getConfig(guildId) {
  const result = await pool.query("SELECT * FROM tournaments_settings WHERE guild_id=$1",[guildId]);
  const row=result.rows[0];
  return row ? {...DEFAULT,...row,premium_options:{...DEFAULT.premium_options,...(row.premium_options||{})}} : {...DEFAULT};
}
async function isPremium(guildId) {
  const result=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]?.premium_status==="premium_permanent";
}
async function isStaff(interaction, config) {
  if(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)||interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;
  const roleCache=interaction.member?.roles?.cache;
  const roleIds=roleCache?.has?roleCache:(Array.isArray(interaction.member?.roles)?new Set(interaction.member.roles):new Set());
  return Array.isArray(config.staff_role_ids)&&config.staff_role_ids.some(id=>roleIds.has(id));
}
async function logEvent(db,tournamentId,actorId,eventType,details={}) {
  await db.query("INSERT INTO tournament_events(tournament_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",
    [tournamentId,actorId||null,eventType,JSON.stringify(details)]);
}
function tournamentEmbed(row,participants=[]) {
  const embed=new EmbedBuilder().setColor(0x397de8).setTitle("🏆 "+row.title.slice(0,240))
    .setDescription(row.description||"Compite, demuestra tu nivel y consigue la victoria.")
    .addFields(
      {name:"ID",value:String(row.id),inline:true},
      {name:"Formato",value:formatName(row.format),inline:true},
      {name:"Participantes",value:String(participants.length)+"/"+row.max_participants,inline:true},
      {name:"Juego",value:row.game||"Sin especificar",inline:true},
      {name:"Estado",value:row.status==="registration"?"Inscripciones abiertas":row.status==="in_progress"?"En curso":row.status==="completed"?"Finalizado":"Cancelado",inline:true}
    );
  if(row.prize_text) embed.addFields({name:"Premio",value:row.prize_text.slice(0,1000),inline:false});
  return embed.setFooter({text:"NEXUS BOT · TORNEOS"});
}
async function publishRegistrationPanel(client,row) {
  const config=await getConfig(row.guild_id);
  const channelId=config.registration_channel_id||row.registration_channel_id;
  if(!channelId) return null;
  const channel=await client.channels.fetch(channelId).catch(()=>null);
  if(!channel?.isTextBased()||!channel.send) return null;
  const participants=await pool.query("SELECT id FROM tournament_participants WHERE tournament_id=$1 AND status='registered'",[row.id]);
  const message=await channel.send({
    embeds:[tournamentEmbed(row,participants.rows)],
    components:[new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("nexus_tournament_join:"+row.id).setLabel("Inscribirme").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("nexus_tournament_info:"+row.id).setLabel("Ver detalles").setStyle(ButtonStyle.Secondary)
    )]
  });
  await pool.query("UPDATE tournaments SET registration_message_id=$2,registration_channel_id=$3 WHERE id=$1",
    [row.id,message.id,channel.id]);
  return message;
}
async function refreshRegistrationPanel(client,guildId,tournamentId) {
  const tournament=await getTournament(guildId,tournamentId);
  if(!tournament||tournament.status!=="registration"||!tournament.registration_message_id||!tournament.registration_channel_id)return;
  const channel=await client.channels.fetch(tournament.registration_channel_id).catch(()=>null);
  const message=channel?.messages?.fetch?await channel.messages.fetch(tournament.registration_message_id).catch(()=>null):null;
  if(!message)return;
  const participants=await pool.query("SELECT id FROM tournament_participants WHERE tournament_id=$1 AND status='registered'",[tournamentId]);
  const full=participants.rowCount>=tournament.max_participants;
  await message.edit({
    embeds:[tournamentEmbed(tournament,participants.rows)],
    components:[new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("nexus_tournament_join:"+tournament.id).setLabel("Inscribirme").setStyle(ButtonStyle.Success).setDisabled(full),
      new ButtonBuilder().setCustomId("nexus_tournament_info:"+tournament.id).setLabel("Ver detalles").setStyle(ButtonStyle.Secondary)
    )]
  }).catch(()=>{});
}
async function disableRegistrationPanel(client,tournamentId) {
  const result=await pool.query("SELECT * FROM tournaments WHERE id=$1",[tournamentId]);
  const tournament=result.rows[0];
  if(!tournament?.registration_message_id||!tournament.registration_channel_id)return;
  const channel=await client.channels.fetch(tournament.registration_channel_id).catch(()=>null);
  const message=channel?.messages?.fetch?await channel.messages.fetch(tournament.registration_message_id).catch(()=>null):null;
  if(!message)return;
  const participants=await pool.query("SELECT id FROM tournament_participants WHERE tournament_id=$1 AND status IN ('registered','active')",[tournamentId]);
  await message.edit({embeds:[tournamentEmbed(tournament,participants.rows)],components:[]}).catch(()=>{});
}
async function getTournament(guildId,id) {
  const result=await pool.query("SELECT * FROM tournaments WHERE guild_id=$1 AND id=$2",[guildId,id]);
  return result.rows[0]||null;
}
async function joinTournament(guildId,tournamentId,user) {
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const result=await db.query("SELECT * FROM tournaments WHERE guild_id=$1 AND id=$2 FOR UPDATE",[guildId,tournamentId]);
    const tournament=result.rows[0];
    if(!tournament||tournament.status!=="registration") throw new Error("Este torneo no está aceptando inscripciones.");
    const count=await db.query("SELECT COUNT(*)::int AS total FROM tournament_participants WHERE tournament_id=$1 AND status='registered'",[tournamentId]);
    if(Number(count.rows[0].total)>=tournament.max_participants) throw new Error("El torneo ya ha alcanzado el límite de participantes.");
    await db.query("INSERT INTO tournament_participants(tournament_id,user_id,display_name) VALUES($1,$2,$3) ON CONFLICT(tournament_id,user_id) DO UPDATE SET status='registered',display_name=EXCLUDED.display_name",
      [tournamentId,user.id,String(user.username||user.globalName||"Participante").slice(0,100)]);
    await logEvent(db,tournamentId,user.id,"participant_joined",{user_id:user.id});
    await db.query("COMMIT");
    return tournament;
  } catch(error) { await db.query("ROLLBACK").catch(()=>{}); throw error; }
  finally { db.release(); }
}
async function leaveTournament(guildId,tournamentId,userId) {
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const result=await db.query("SELECT status FROM tournaments WHERE guild_id=$1 AND id=$2 FOR UPDATE",[guildId,tournamentId]);
    if(!result.rowCount||result.rows[0].status!=="registration") throw new Error("Solo puedes retirarte antes de que comience el torneo.");
    const deleted=await db.query("DELETE FROM tournament_participants WHERE tournament_id=$1 AND user_id=$2 AND status='registered' RETURNING id",[tournamentId,userId]);
    if(!deleted.rowCount) throw new Error("No tienes una inscripción activa en este torneo.");
    await logEvent(db,tournamentId,userId,"participant_left",{user_id:userId});
    await db.query("COMMIT");
  } catch(error) { await db.query("ROLLBACK").catch(()=>{}); throw error; }
  finally { db.release(); }
}
async function startTournament(guildId,tournamentId,actorId) {
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const found=await db.query("SELECT * FROM tournaments WHERE guild_id=$1 AND id=$2 FOR UPDATE",[guildId,tournamentId]);
    const tournament=found.rows[0];
    if(!tournament||tournament.status!=="registration") throw new Error("El torneo no está en fase de inscripción.");
    const players=(await db.query("SELECT id FROM tournament_participants WHERE tournament_id=$1 AND status='registered' ORDER BY registered_at,id",[tournamentId])).rows;
    if(players.length<2) throw new Error("Se necesitan al menos dos participantes.");
    if(tournament.format==="single_elimination") {
      const matches=Math.ceil(players.length/2);
      for(let i=0;i<matches;i++) {
        const a=players[i*2]?.id||null,b=players[i*2+1]?.id||null;
        const bye=!a||!b;
        await db.query(
          "INSERT INTO tournament_matches(tournament_id,round_number,match_number,participant_a_id,participant_b_id,winner_participant_id,status) VALUES($1,1,$2,$3,$4,$5,$6)",
          [tournamentId,i+1,a,b,bye?(a||b):null,bye?"bye":"pending"]
        );
      }
      await db.query("UPDATE tournament_participants SET status='active' WHERE tournament_id=$1 AND status='registered'",[tournamentId]);
    } else {
      let match=0;
      for(let i=0;i<players.length;i++) for(let j=i+1;j<players.length;j++) {
        match++;
        await db.query("INSERT INTO tournament_matches(tournament_id,round_number,match_number,participant_a_id,participant_b_id,status) VALUES($1,1,$2,$3,$4,'pending')",
          [tournamentId,match,players[i].id,players[j].id]);
      }
      await db.query("UPDATE tournament_participants SET status='active' WHERE tournament_id=$1 AND status='registered'",[tournamentId]);
    }
    await db.query("UPDATE tournaments SET status='in_progress',updated_at=NOW() WHERE id=$1",[tournamentId]);
    await logEvent(db,tournamentId,actorId,"tournament_started",{participants:players.length,format:tournament.format});
    await db.query("COMMIT");
  } catch(error) { await db.query("ROLLBACK").catch(()=>{}); throw error; }
  finally { db.release(); }
}
async function advanceSingleElimination(tournamentId) {
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const tournament=(await db.query("SELECT * FROM tournaments WHERE id=$1 FOR UPDATE",[tournamentId])).rows[0];
    if(!tournament||tournament.status!=="in_progress"||tournament.format!=="single_elimination") { await db.query("ROLLBACK");return; }
    const round=await db.query("SELECT COALESCE(MAX(round_number),1)::int AS current FROM tournament_matches WHERE tournament_id=$1",[tournamentId]);
    const current=Number(round.rows[0].current);
    const matches=await db.query("SELECT * FROM tournament_matches WHERE tournament_id=$1 AND round_number=$2 ORDER BY match_number",[tournamentId,current]);
    if(!matches.rowCount||matches.rows.some(m=>!["confirmed","bye"].includes(m.status))) { await db.query("ROLLBACK");return; }
    const winners=matches.rows.map(m=>m.winner_participant_id).filter(Boolean);
    if(winners.length===1) {
      await db.query("UPDATE tournament_participants SET status=CASE WHEN id=$2 THEN 'winner' ELSE CASE WHEN status='active' THEN 'eliminated' ELSE status END END WHERE tournament_id=$1",[tournamentId,winners[0]]);
      await db.query("UPDATE tournaments SET status='completed',winner_user_id=(SELECT user_id FROM tournament_participants WHERE id=$2),finished_at=NOW(),updated_at=NOW() WHERE id=$1",[tournamentId,winners[0]]);
      await logEvent(db,tournamentId,null,"tournament_completed",{winner_participant_id:winners[0]});
      await db.query("COMMIT");return;
    }
    if(winners.length<2) { await db.query("ROLLBACK");return; }
    const nextRound=current+1;
    for(let i=0;i<winners.length;i+=2) {
      const a=winners[i],b=winners[i+1]||null,bye=!b;
      await db.query("INSERT INTO tournament_matches(tournament_id,round_number,match_number,participant_a_id,participant_b_id,winner_participant_id,status) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [tournamentId,nextRound,Math.floor(i/2)+1,a,b,bye?a:null,bye?"bye":"pending"]);
    }
    await logEvent(db,tournamentId,null,"round_advanced",{round:nextRound});
    await db.query("COMMIT");
  } catch(error) { await db.query("ROLLBACK").catch(()=>{});throw error; }
  finally { db.release(); }
}
async function finalizeRoundRobin(tournamentId) {
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const tournament=await db.query("SELECT status FROM tournaments WHERE id=$1 FOR UPDATE",[tournamentId]);
    if(!tournament.rowCount||tournament.rows[0].status!=="in_progress"){await db.query("ROLLBACK");return;}
    const result=await db.query(
      "SELECT p.id AS winner_participant_id,p.user_id,p.display_name,COUNT(*) FILTER (WHERE m.winner_participant_id=p.id)::int AS wins,COALESCE(SUM(CASE WHEN m.participant_a_id=p.id THEN m.score_a-m.score_b ELSE m.score_b-m.score_a END),0)::int AS score_diff,COALESCE(SUM(CASE WHEN m.participant_a_id=p.id THEN m.score_a ELSE m.score_b END),0)::int AS points_for FROM tournament_participants p JOIN tournament_matches m ON (m.participant_a_id=p.id OR m.participant_b_id=p.id) WHERE p.tournament_id=$1 GROUP BY p.id,p.user_id,p.display_name ORDER BY wins DESC,score_diff DESC,points_for DESC,p.display_name LIMIT 1",
      [tournamentId]);
    if(!result.rowCount){await db.query("ROLLBACK");return;}
    await db.query("UPDATE tournament_participants SET status=CASE WHEN id=$2 THEN 'winner' ELSE 'eliminated' END WHERE tournament_id=$1",[tournamentId,result.rows[0].winner_participant_id]);
    await db.query("UPDATE tournaments SET status='completed',winner_user_id=$2,finished_at=NOW(),updated_at=NOW() WHERE id=$1",[tournamentId,result.rows[0].user_id]);
    await logEvent(db,tournamentId,null,"tournament_completed",{winner_user_id:result.rows[0].user_id});
    await db.query("COMMIT");
  } catch(error){await db.query("ROLLBACK").catch(()=>{});throw error;}
  finally{db.release();}
}
async function confirmMatch(interaction,matchId,config) {
  const guildId=interaction.guildId,actorId=interaction.user.id;
  const db=await pool.connect();
  let tournamentId=null,format=null;
  try {
    await db.query("BEGIN");
    const result=await db.query(
      "SELECT m.*,t.guild_id,t.format,t.status AS tournament_status FROM tournament_matches m JOIN tournaments t ON t.id=m.tournament_id WHERE t.guild_id=$1 AND m.id=$2 FOR UPDATE",
      [guildId,matchId]);
    const match=result.rows[0];
    if(!match||match.status!=="reported"||match.tournament_status!=="in_progress") throw new Error("No hay un resultado pendiente de confirmación para ese partido.");
    const participants=await db.query("SELECT id,user_id FROM tournament_participants WHERE id=ANY($1::bigint[])",[[match.participant_a_id,match.participant_b_id].filter(Boolean)]);
    const opponentId=participants.rows.find(p=>p.user_id!==match.reported_by)?.user_id;
    const staff=await isStaff(interaction,config);
    if(actorId!==opponentId&&!staff) throw new Error("Solo el rival o el equipo autorizado puede confirmar el resultado.");
    await db.query("UPDATE tournament_matches SET status='confirmed',confirmed_by=$2,updated_at=NOW() WHERE id=$1",[matchId,actorId]);
    await logEvent(db,match.tournament_id,actorId,"match_confirmed",{match_id:matchId});
    tournamentId=match.tournament_id;format=match.format;
    await db.query("COMMIT");
  } catch(error) { await db.query("ROLLBACK").catch(()=>{});throw error; }
  finally { db.release(); }
  if(format==="single_elimination") await advanceSingleElimination(tournamentId);
  else {
    const pending=await pool.query("SELECT COUNT(*)::int AS total FROM tournament_matches WHERE tournament_id=$1 AND status NOT IN ('confirmed','bye')",[tournamentId]);
    if(Number(pending.rows[0].total)===0) await finalizeRoundRobin(tournamentId);
  }
}
async function reportMatch(guildId,matchId,actorId,scoreA,scoreB) {
  if(scoreA===scoreB) throw new Error("El marcador no puede terminar en empate.");
  const match=await pool.query(
    "SELECT m.*,t.status AS tournament_status FROM tournament_matches m JOIN tournaments t ON t.id=m.tournament_id WHERE t.guild_id=$1 AND m.id=$2",
    [guildId,matchId]);
  const row=match.rows[0];
  if(!row||row.status!=="pending"||row.tournament_status!=="in_progress") throw new Error("Ese partido no está disponible para registrar un resultado.");
  const players=await pool.query("SELECT id,user_id FROM tournament_participants WHERE id=ANY($1::bigint[])",[[row.participant_a_id,row.participant_b_id]]);
  if(!players.rows.some(p=>p.user_id===actorId)) throw new Error("Solo los participantes del partido pueden enviar el resultado.");
  const winner=scoreA>scoreB?row.participant_a_id:row.participant_b_id;
  const updated=await pool.query(
    "UPDATE tournament_matches SET score_a=$2,score_b=$3,winner_participant_id=$4,status='reported',reported_by=$5,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING id",
    [matchId,scoreA,scoreB,winner,actorId]);
  if(!updated.rowCount) throw new Error("El resultado ya ha sido enviado por otra persona.");
  await pool.query("INSERT INTO tournament_events(tournament_id,actor_id,event_type,details) VALUES($1,$2,'match_reported',$3::jsonb)",
    [row.tournament_id,actorId,JSON.stringify({match_id:matchId,score_a:scoreA,score_b:scoreB})]);
}
async function renderBracket(guildId,tournamentId) {
  const tournament=await getTournament(guildId,tournamentId);
  if(!tournament) throw new Error("No se encontró ese torneo.");
  const matches=await pool.query(
    "SELECT m.*,a.display_name AS name_a,b.display_name AS name_b,w.display_name AS winner_name FROM tournament_matches m LEFT JOIN tournament_participants a ON a.id=m.participant_a_id LEFT JOIN tournament_participants b ON b.id=m.participant_b_id LEFT JOIN tournament_participants w ON w.id=m.winner_participant_id WHERE m.tournament_id=$1 ORDER BY m.round_number,m.match_number",
    [tournamentId]);
  if(!matches.rowCount) return "Todavía no se ha iniciado el cuadro de competición.";
  let description=matches.rows.slice(0,30).map(m=>{
    const a=m.name_a||"BYE",b=m.name_b||"BYE";
    const score=m.score_a===null?"": " · "+m.score_a+"-"+m.score_b;
    const state=m.status==="confirmed"||m.status==="bye"?"Confirmado":m.status==="reported"?"Pendiente de confirmación":"Pendiente";
    return "**Ronda "+m.round_number+" · Partido "+m.id+"**\n"+a+" vs "+b+score+" · "+state+(m.winner_name?"\nGanador: **"+m.winner_name+"**":"");
  }).join("\n\n");
  if(tournament.format==="round_robin") {
    const standings=await pool.query(
      "SELECT p.display_name,COUNT(*) FILTER (WHERE m.winner_participant_id=p.id)::int AS wins,COALESCE(SUM(CASE WHEN m.participant_a_id=p.id THEN m.score_a-m.score_b ELSE m.score_b-m.score_a END),0)::int AS score_diff FROM tournament_participants p JOIN tournament_matches m ON (m.participant_a_id=p.id OR m.participant_b_id=p.id) WHERE p.tournament_id=$1 GROUP BY p.id,p.display_name ORDER BY wins DESC,score_diff DESC,p.display_name LIMIT 32",
      [tournamentId]);
    const lines=standings.rows.map((row,index)=>(index+1)+". **"+row.display_name+"** · "+row.wins+" victorias · "+(row.score_diff>0?"+":"")+row.score_diff);
    description+="\n\n**Clasificación**\n"+(lines.join("\n")||"Aún no hay resultados confirmados.");
  }
  return description.length>3800?description.slice(0,3790)+"\n…":description;
}
async function listTournaments(guildId) {
  return (await pool.query("SELECT * FROM tournaments WHERE guild_id=$1 AND status IN ('registration','in_progress') ORDER BY created_at DESC LIMIT 10",[guildId])).rows;
}
function responseEmbed(title,description,ephemeral=true) {
  return {embeds:[new EmbedBuilder().setColor(0x397de8).setTitle(title).setDescription(description).setFooter({text:"NEXUS BOT · TORNEOS"})],ephemeral};
}
export async function applyTournamentsControlConfig(guildId,config,updatedAt) {
  if(!isValidId(guildId)||!config||typeof config!=="object") return false;
  const previous=await pool.query("SELECT control_updated_at FROM tournaments_settings WHERE guild_id=$1",[guildId]);
  if(previous.rows[0]?.control_updated_at&&new Date(previous.rows[0].control_updated_at)>=new Date(updatedAt))return false;
  const staff=Array.isArray(config.staff_role_ids)?config.staff_role_ids.filter(isValidId).slice(0,30):[];
  const premiumOptions={
    round_robin:config.premium_options?.round_robin===true,
    expanded_capacity:config.premium_options?.expanded_capacity===true
  };
  await pool.query(
    "INSERT INTO tournaments_settings(guild_id,enabled,registration_channel_id,announcement_channel_id,staff_role_ids,premium_options,control_updated_at,updated_at) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,NOW()) ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,registration_channel_id=EXCLUDED.registration_channel_id,announcement_channel_id=EXCLUDED.announcement_channel_id,staff_role_ids=EXCLUDED.staff_role_ids,premium_options=EXCLUDED.premium_options,control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()",
    [guildId,Boolean(config.enabled),isValidId(config.registration_channel_id)?config.registration_channel_id:null,isValidId(config.announcement_channel_id)?config.announcement_channel_id:null,JSON.stringify(staff),JSON.stringify(premiumOptions),updatedAt]);
  return true;
}
export async function handleTournamentsInteraction(interaction) {
  try {
    if(interaction.isButton()&&interaction.customId.startsWith("nexus_tournament_")) {
      const [action,idText]=interaction.customId.replace("nexus_tournament_","").split(":");
      const id=Number(idText);
      if(action==="join") {
        const config=await getConfig(interaction.guildId);
        if(!config.enabled)throw new Error("El módulo Torneos está desactivado en NEXUS CONTROL.");
        await joinTournament(interaction.guildId,id,interaction.user);
        await refreshRegistrationPanel(interaction.client,interaction.guildId,id);
        await replyEmbed(interaction, {content:"Te has inscrito correctamente en el torneo.",ephemeral:true});
      } else if(action==="info") {
        const tournament=await getTournament(interaction.guildId,id);
        if(!tournament) throw new Error("No se encontró ese torneo.");
        await replyEmbed(interaction, responseEmbed("🏆 "+tournament.title,"Formato: "+formatName(tournament.format)+"\nLímite: "+tournament.max_participants+" participantes\nEstado: "+tournament.status));
      }
      return;
    }
    if(!interaction.isChatInputCommand()||interaction.commandName!=="torneos"||!interaction.inGuild())return;
    const sub=interaction.options.getSubcommand();
    const id=interaction.options.getInteger("id");
    const config=await getConfig(interaction.guildId);
    if(sub==="crear") {
      if(!await isStaff(interaction,config)) throw new Error("Solo el equipo autorizado puede crear torneos.");
      if(!config.enabled) throw new Error("El módulo Torneos está desactivado en NEXUS CONTROL.");
      const format=interaction.options.getString("formato");
      const max=interaction.options.getInteger("participantes");
      const premium=await isPremium(interaction.guildId);
      if(format==="round_robin"&&(!premium||!config.premium_options.round_robin)) throw new Error("El formato todos contra todos requiere NEXUS BOT PREMIUM y estar activado en NEXUS CONTROL.");
      if(max>16&&(!premium||!config.premium_options.expanded_capacity)) throw new Error("El límite FREE es de 16 participantes. Activa la ampliación PREMIUM en NEXUS CONTROL para permitir hasta 64.");
      if(format==="round_robin"&&max>32) throw new Error("El formato todos contra todos admite hasta 32 participantes.");
      const active=await pool.query("SELECT id FROM tournaments WHERE guild_id=$1 AND status IN ('registration','in_progress') LIMIT 1",[interaction.guildId]);
      if(active.rowCount) throw new Error("Ya hay un torneo abierto o en curso en este servidor.");
      const inserted=await pool.query(
        "INSERT INTO tournaments(guild_id,title,description,game,format,max_participants,prize_text,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
        [interaction.guildId,interaction.options.getString("nombre"),interaction.options.getString("descripcion")||"",interaction.options.getString("juego")||"",format,max,interaction.options.getString("premio")||"",interaction.user.id]);
      await pool.query("INSERT INTO tournament_events(tournament_id,actor_id,event_type,details) VALUES($1,$2,'tournament_created','{}'::jsonb)",[inserted.rows[0].id,interaction.user.id]);
      const message=await publishRegistrationPanel(interaction.client,inserted.rows[0]);
      const target=message?"Panel publicado en el canal configurado.":"No hay canal de inscripción configurado; comparte el ID del torneo para que se inscriban con /torneos unirse.";
      await replyEmbed(interaction, responseEmbed("Torneo creado · #"+inserted.rows[0].id,target+"\nFormato: "+formatName(format)+"\nParticipantes máximos: "+max));
      return;
    }
    if(sub==="listar") {
      const rows=await listTournaments(interaction.guildId);
      await replyEmbed(interaction, responseEmbed("🏆 Torneos del servidor",rows.length?rows.map(t=>"#"+t.id+" · **"+t.title+"** · "+(t.status==="registration"?"Inscripciones abiertas":"En curso")+" · "+formatName(t.format)).join("\n"):"No hay torneos abiertos actualmente."));
      return;
    }
    if(sub==="unirse") {
      if(!config.enabled)throw new Error("El módulo Torneos está desactivado en NEXUS CONTROL.");
      await joinTournament(interaction.guildId,id,interaction.user);
      await refreshRegistrationPanel(interaction.client,interaction.guildId,id);
      await replyEmbed(interaction, {content:"Te has inscrito correctamente.",ephemeral:true});return;
    }
    if(sub==="salir") {
      await leaveTournament(interaction.guildId,id,interaction.user.id);
      await refreshRegistrationPanel(interaction.client,interaction.guildId,id);
      await replyEmbed(interaction, {content:"Tu inscripción ha sido retirada.",ephemeral:true});return;
    }
    if(sub==="iniciar") {
      if(!await isStaff(interaction,config))throw new Error("Solo el equipo autorizado puede iniciar torneos.");
      const tournament=await getTournament(interaction.guildId,id);
      if(!tournament)throw new Error("No se encontró ese torneo.");
      const premium=await isPremium(interaction.guildId);
      if(tournament.format==="round_robin"&&(!premium||!config.premium_options.round_robin))throw new Error("El formato todos contra todos requiere NEXUS BOT PREMIUM y estar activado en NEXUS CONTROL.");
      if(tournament.max_participants>16&&(!premium||!config.premium_options.expanded_capacity))throw new Error("Este torneo necesita la ampliación de capacidad PREMIUM activa.");
      await startTournament(interaction.guildId,id,interaction.user.id);
      await disableRegistrationPanel(interaction.client,id);
      const channelId=config.announcement_channel_id;
      const channel=channelId?await interaction.client.channels.fetch(channelId).catch(()=>null):interaction.channel;
      if(channel?.isTextBased())await channel.send({embeds:responseEmbed("⚔️ ¡Comienza "+tournament.title+"!","El cuadro ya está generado. Consulta /torneos cuadro id:"+id).embeds});
      await replyEmbed(interaction, {content:"Torneo iniciado y cuadro generado.",ephemeral:true});return;
    }
    if(sub==="cuadro") {
      const description=await renderBracket(interaction.guildId,id);
      await replyEmbed(interaction, responseEmbed("🏆 Cuadro del torneo #"+id,description));return;
    }
    if(sub==="resultado") {
      await reportMatch(interaction.guildId,interaction.options.getInteger("partido"),interaction.user.id,interaction.options.getInteger("marcador_a"),interaction.options.getInteger("marcador_b"));
      await replyEmbed(interaction, {content:"Resultado enviado. El rival debe confirmarlo con /torneos confirmar.",ephemeral:true});return;
    }
    if(sub==="confirmar") {
      await confirmMatch(interaction,interaction.options.getInteger("partido"),config);
      await replyEmbed(interaction, {content:"Resultado confirmado. El cuadro se ha actualizado.",ephemeral:true});return;
    }
    if(sub==="cancelar") {
      if(!await isStaff(interaction,config))throw new Error("Solo el equipo autorizado puede cancelar torneos.");
      const reason=interaction.options.getString("motivo");
      const db=await pool.connect();
      try{await db.query("BEGIN");const found=await db.query("SELECT id FROM tournaments WHERE guild_id=$1 AND id=$2 AND status IN ('registration','in_progress') FOR UPDATE",[interaction.guildId,id]);if(!found.rowCount)throw new Error("No hay un torneo activo con ese ID.");await db.query("UPDATE tournaments SET status='cancelled',updated_at=NOW(),finished_at=NOW() WHERE id=$1",[id]);await logEvent(db,id,interaction.user.id,"tournament_cancelled",{reason});await db.query("COMMIT");}
      catch(error){await db.query("ROLLBACK").catch(()=>{});throw error;}finally{db.release();}
      await disableRegistrationPanel(interaction.client,id);
      await replyEmbed(interaction, {content:"Torneo cancelado. Motivo: "+reason,ephemeral:true});return;
    }
  } catch(error) {
    const message=error instanceof Error?error.message:"No se pudo completar la acción.";
    if(interaction.deferred||interaction.replied)await followUpEmbed(interaction, {content:message,ephemeral:true}).catch(()=>{});
    else await replyEmbed(interaction, {content:message,ephemeral:true}).catch(()=>{});
  }
}

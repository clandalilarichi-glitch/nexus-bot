import { ActionRowBuilder, EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";

const COLOR=0x5865f2;
const ALERT=0xed4245;
const configs=new Map();
let processingPollExpirations=false;

export const pollsCommandDefinitions=[
  new SlashCommandBuilder()
    .setName("encuesta")
    .setDescription("Crea y gestiona encuestas del servidor.")
    .addSubcommand(sub=>sub.setName("crear").setDescription("Publica una nueva encuesta.")
      .addStringOption(option=>option.setName("pregunta").setDescription("Pregunta de la encuesta.").setRequired(true).setMaxLength(1000))
      .addStringOption(option=>option.setName("opciones").setDescription("Opciones separadas por | o por líneas.").setRequired(true).setMaxLength(2000))
      .addIntegerOption(option=>option.setName("duracion").setDescription("Duración en minutos (por defecto 60).").setMinValue(1).setMaxValue(43200))
      .addBooleanOption(option=>option.setName("seleccion_multiple").setDescription("Permite votar por varias opciones (PREMIUM).")))
    .addSubcommand(sub=>sub.setName("activos").setDescription("Muestra las encuestas activas."))
    .addSubcommand(sub=>sub.setName("resultados").setDescription("Consulta los resultados de una encuesta.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la encuesta.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("votantes").setDescription("Consulta quién ha votado (si la encuesta no es anónima).")
      .addStringOption(option=>option.setName("id").setDescription("ID de la encuesta.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("cerrar").setDescription("Cierra una encuesta activa.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la encuesta.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("historial").setDescription("Consulta el historial de encuestas."))
    .toJSON()
];

function makeEmbed(title,description,color=COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({text:"NEXUS BOT · Encuestas"}).setTimestamp();
}
function validId(value) { return typeof value==="string"&&/^\d{17,20}$/.test(value); }
export function setPollsConfig(guildId,config,updatedAt) {
  if(!validId(guildId)) return false;
  const timestamp=new Date(updatedAt).getTime();
  if(!Number.isFinite(timestamp)) return false;
  const previous=configs.get(guildId);
  if(previous&&previous.updatedAt>=timestamp) return false;
  const value=config&&typeof config==="object"?config:{};
  const premium=value.premium_options&&typeof value.premium_options==="object"?value.premium_options:{};
  configs.set(guildId,{
    updatedAt:timestamp,
    enabled:value.enabled===true,
    channelId:validId(value.channel_id)?value.channel_id:null,
    staffRoleIds:Array.isArray(value.staff_role_ids)?value.staff_role_ids.filter(validId).slice(0,100):[],
    multiSelect:premium.multi_select===true,
    anonymousVoting:premium.anonymous_voting===true
  });
  return true;
}
async function hasPermanentPremium(guildId) {
  const settings=await getGuildSettings(guildId).catch(()=>null);
  return settings?.premium_status==="premium_permanent";
}
function memberRoleIds(interaction) {
  const roles=interaction.member?.roles;
  if(Array.isArray(roles)) return roles;
  if(roles?.cache) return [...roles.cache.keys()];
  return [];
}
function canManage(interaction,config) {
  if(interaction.guild?.ownerId===interaction.user.id) return true;
  const permissions=interaction.memberPermissions;
  if(permissions?.has(PermissionFlagsBits.Administrator)||permissions?.has(PermissionFlagsBits.ManageGuild)||permissions?.has(PermissionFlagsBits.ManageMessages)) return true;
  const roles=memberRoleIds(interaction);
  return config.staffRoleIds.some(id=>roles.includes(id));
}
function parseOptions(value) {
  return [...new Set(value.split(/[\n|]+/).map(item=>item.trim()).filter(Boolean).map(item=>item.slice(0,100)))];
}
async function getPoll(guildId,id) {
  if(!/^\d{1,20}$/.test(id||"")) return null;
  const result=await pool.query("SELECT * FROM polls WHERE guild_id=$1 AND id=$2",[guildId,id]);
  return result.rows[0]||null;
}
async function getVoteCounts(pollId) {
  const result=await pool.query("SELECT option_index,COUNT(*)::int AS total FROM poll_votes WHERE poll_id=$1 GROUP BY option_index",[pollId]);
  return new Map(result.rows.map(row=>[Number(row.option_index),Number(row.total)]));
}
async function addPollEvent(pollId,actorId,eventType,details={}) {
  await pool.query("INSERT INTO poll_events(poll_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",[pollId,actorId||null,eventType,JSON.stringify(details)]);
}
function voteMenu(poll) {
  if(poll.status!=="active") return [];
  const menu=new StringSelectMenuBuilder().setCustomId("nexus_poll_vote:"+poll.id).setPlaceholder(poll.multi_select?"Selecciona una o varias opciones":"Selecciona una opción").setMinValues(1).setMaxValues(poll.multi_select?poll.options.length:1)
    .addOptions(poll.options.map((option,index)=>({label:option.slice(0,100),value:String(index)})));
  return [new ActionRowBuilder().addComponents(menu)];
}
async function buildPollEmbed(poll) {
  const counts=await getVoteCounts(poll.id);
  const totalResult=await pool.query("SELECT COUNT(DISTINCT user_id)::int AS total FROM poll_votes WHERE poll_id=$1",[poll.id]);
  const total=Number(totalResult.rows[0]?.total||0);
  const lines=poll.options.map((option,index)=>{
    const votes=counts.get(index)||0;
    const percent=total?Math.round(votes/total*100):0;
    const bar="█".repeat(Math.round(percent/10))+"░".repeat(10-Math.round(percent/10));
    return "**"+(index+1)+". "+option.slice(0,70)+"**\n"+bar+"  "+votes+" votos ("+percent+"%)";
  });
  const endsAt=Math.floor(new Date(poll.ends_at).getTime()/1000);
  const description=(poll.question.slice(0,1000)+"\n\n"+lines.join("\n\n")+"\n\n**"+(poll.multi_select?"Participantes":"Votos totales")+":** "+total+"\n**Cierre:** "+(poll.status==="active"?"<t:"+endsAt+":R>":poll.status==="expired"?"Encuesta finalizada por tiempo":"Encuesta cerrada")).slice(0,4000);
  const embed=makeEmbed("📊 Encuesta #"+poll.id,description,poll.status==="active"?COLOR:0x747f8d);
  if(poll.multi_select) embed.addFields({name:"Tipo de votación",value:"Selección múltiple",inline:true});
  if(poll.anonymous) embed.addFields({name:"Privacidad",value:"Votación anónima",inline:true});
  return embed;
}
async function refreshPollMessage(guild,poll) {
  if(!poll.channel_id||!poll.message_id) return;
  const channel=await guild.channels.fetch(poll.channel_id).catch(()=>null);
  if(!channel?.isTextBased()) return;
  const message=await channel.messages.fetch(poll.message_id).catch(()=>null);
  if(!message) return;
  await message.edit({embeds:[await buildPollEmbed(poll)],components:voteMenu(poll),allowedMentions:{parse:[]}}).catch(error=>console.error("[ENCUESTAS] No se pudo actualizar la encuesta:",error));
}
async function createPoll(interaction,config,premium) {
  await interaction.deferReply({ephemeral:true});
  if(!config.enabled) return interaction.editReply({embeds:[makeEmbed("Módulo desactivado","Activa Encuestas desde NEXUS CONTROL.",ALERT)],ephemeral:true});
  if(!canManage(interaction,config)) return interaction.editReply({embeds:[makeEmbed("Acceso restringido","Necesitas permisos de moderación o un rol autorizado para crear encuestas.",ALERT)],ephemeral:true});
  if(!config.channelId) return interaction.editReply({embeds:[makeEmbed("Canal sin configurar","Selecciona un canal para publicar las encuestas.",ALERT)],ephemeral:true});
  const question=interaction.options.getString("pregunta",true).trim();
  if(question.length<5) return interaction.editReply({embeds:[makeEmbed("Pregunta demasiado corta","La pregunta debe tener al menos 5 caracteres.",ALERT)],ephemeral:true});
  const options=parseOptions(interaction.options.getString("opciones",true));
  const maxOptions=premium?25:5;
  if(options.length<2||options.length>maxOptions) return interaction.editReply({embeds:[makeEmbed("Opciones no válidas","Debes indicar entre 2 y "+maxOptions+" opciones, separadas por | o por líneas.",ALERT)],ephemeral:true});
  const multiRequested=interaction.options.getBoolean("seleccion_multiple")===true;
  if(multiRequested&&(!premium||!config.multiSelect)) return interaction.editReply({embeds:[makeEmbed("Función PREMIUM","La selección múltiple requiere PREMIUM y debe estar activada en NEXUS CONTROL.",ALERT)],ephemeral:true});
  const duration=interaction.options.getInteger("duracion")||60;
  const maxDuration=premium?43200:10080;
  if(duration<1||duration>maxDuration) return interaction.editReply({embeds:[makeEmbed("Duración no válida","La duración máxima es "+maxDuration+" minutos en tu plan actual.",ALERT)],ephemeral:true});
  const activeLimit=premium?10:1;
  const channel=await interaction.guild.channels.fetch(config.channelId).catch(()=>null);
  const botMember=interaction.guild.members.me;
  if(!channel?.isTextBased()||!botMember||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)) return interaction.editReply({embeds:[makeEmbed("Canal no disponible","El bot no puede publicar embeds en el canal configurado.",ALERT)],ephemeral:true});
  const anonymous=premium&&config.anonymousVoting;
  const endsAt=new Date(Date.now()+duration*60_000);
  let poll;
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT id FROM guilds WHERE id=$1 FOR UPDATE",[interaction.guildId]);
    const active=await db.query("SELECT COUNT(*)::int AS total FROM polls WHERE guild_id=$1 AND status='active' AND ends_at>NOW()",[interaction.guildId]);
    if(active.rows[0]?.total>=activeLimit) {
      await db.query("ROLLBACK");
      return interaction.editReply({embeds:[makeEmbed("Límite de encuestas activas","Puedes tener hasta "+activeLimit+" encuestas activas a la vez.",ALERT)],ephemeral:true});
    }
    const saved=await db.query("INSERT INTO polls(guild_id,creator_id,question,options,multi_select,anonymous,ends_at) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING *",[interaction.guildId,interaction.user.id,question,JSON.stringify(options),multiRequested,anonymous,endsAt]);
    poll=saved.rows[0];
    await db.query("INSERT INTO poll_events(poll_id,actor_id,event_type,details) VALUES($1,$2,'created',$3::jsonb)",[poll.id,interaction.user.id,JSON.stringify({duration,multiSelect:multiRequested,anonymous})]);
    await db.query("COMMIT");
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { db.release(); }
  let posted=null;
  try {
    posted=await channel.send({embeds:[await buildPollEmbed(poll)],components:voteMenu(poll),allowedMentions:{parse:[]}});
    const linked=await pool.query("UPDATE polls SET channel_id=$2,message_id=$3 WHERE id=$1 RETURNING id",[poll.id,channel.id,posted.id]);
    if(!linked.rowCount) throw new Error("No se pudo vincular el mensaje a la encuesta.");
  } catch(error) {
    if(posted) await posted.delete().catch(()=>{});
    await pool.query("DELETE FROM polls WHERE id=$1",[poll.id]).catch(()=>{});
    console.error("[ENCUESTAS] No se pudo publicar la encuesta:",error);
    return interaction.editReply({embeds:[makeEmbed("No se pudo publicar","Comprueba los permisos del bot en el canal configurado.",ALERT)],ephemeral:true});
  }
  return interaction.editReply({embeds:[makeEmbed("Encuesta publicada","La encuesta **#"+poll.id+"** se ha publicado en <#"+channel.id+">.")],ephemeral:true});
}

async function closePoll(guild,poll,status="closed") {
  const updated=await pool.query("UPDATE polls SET status=$2,closed_at=NOW() WHERE id=$1 AND status='active' RETURNING *",[poll.id,status]);
  if(!updated.rowCount) return poll;
  await addPollEvent(poll.id,null,status==="expired"?"expired":"closed",{});
  await refreshPollMessage(guild,updated.rows[0]);
  return updated.rows[0];
}
async function handleVote(interaction,config) {
  await interaction.deferReply({ephemeral:true});
  if(!config.enabled) return interaction.editReply({embeds:[makeEmbed("Encuestas desactivadas","El módulo Encuestas está desactivado en este servidor.",ALERT)],ephemeral:true});
  const id=interaction.customId.split(":")[1];
  const selected=interaction.values.map(value=>Number(value));
  const db=await pool.connect();
  let poll=null;
  let expired=false;
  try {
    await db.query("BEGIN");
    const found=await db.query("SELECT * FROM polls WHERE guild_id=$1 AND id=$2 FOR UPDATE",[interaction.guildId,id]);
    poll=found.rows[0]||null;
    if(!poll) {
      await db.query("ROLLBACK");
      return interaction.editReply({embeds:[makeEmbed("Encuesta no encontrada","No existe esa encuesta.",ALERT)],ephemeral:true});
    }
    if(poll.status!=="active") {
      await db.query("ROLLBACK");
      return interaction.editReply({embeds:[makeEmbed("Votación cerrada","Esta encuesta ya no admite votos.",ALERT)],ephemeral:true});
    }
    if(new Date(poll.ends_at).getTime()<=Date.now()) {
      const updated=await db.query("UPDATE polls SET status='expired',closed_at=NOW() WHERE id=$1 AND status='active' RETURNING *",[poll.id]);
      if(updated.rowCount) await db.query("INSERT INTO poll_events(poll_id,actor_id,event_type,details) VALUES($1,NULL,'expired','{}'::jsonb)",[poll.id]);
      poll=updated.rows[0]||poll;
      expired=true;
      await db.query("COMMIT");
    } else {
      if(!selected.length||selected.length>(poll.multi_select?poll.options.length:1)||selected.some(index=>!Number.isInteger(index)||index<0||index>=poll.options.length)||new Set(selected).size!==selected.length||(!poll.multi_select&&selected.length!==1)) {
        await db.query("ROLLBACK");
        return interaction.editReply({embeds:[makeEmbed("Voto no válido","Selecciona opciones válidas para esta encuesta.",ALERT)],ephemeral:true});
      }
      const previous=await db.query("SELECT option_index FROM poll_votes WHERE poll_id=$1 AND user_id=$2",[poll.id,interaction.user.id]);
      const changed=previous.rowCount>0;
      await db.query("DELETE FROM poll_votes WHERE poll_id=$1 AND user_id=$2",[poll.id,interaction.user.id]);
      for(const optionIndex of selected) await db.query("INSERT INTO poll_votes(poll_id,user_id,option_index) VALUES($1,$2,$3)",[poll.id,interaction.user.id,optionIndex]);
      await db.query("INSERT INTO poll_events(poll_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",[poll.id,interaction.user.id,changed?"changed":"voted",JSON.stringify({options:selected})]);
      await db.query("COMMIT");
    }
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { db.release(); }
  const current=await getPoll(interaction.guildId,id);
  await refreshPollMessage(interaction.guild,current);
  if(expired) return interaction.editReply({embeds:[makeEmbed("Votación cerrada","Esta encuesta ya no admite votos.",ALERT)],ephemeral:true});
  return interaction.editReply({embeds:[makeEmbed("Voto registrado","Tu voto se ha registrado correctamente.")],ephemeral:true});
}

async function staffCommand(interaction,config,premium,subcommand) {
  if(subcommand==="activos") {
    const result=await pool.query("SELECT id,question,ends_at FROM polls WHERE guild_id=$1 AND status='active' AND ends_at>NOW() ORDER BY created_at DESC LIMIT 20",[interaction.guildId]);
    const description=(result.rows.map(row=>"**#"+row.id+"** · "+row.question.slice(0,120)+" · cierra <t:"+Math.floor(new Date(row.ends_at).getTime()/1000)+":R>").join("\n")||"No hay encuestas activas.").slice(0,4000);
    return interaction.reply({embeds:[makeEmbed("📊 Encuestas activas",description)],ephemeral:true});
  }
  if(subcommand==="resultados") {
    const poll=await getPoll(interaction.guildId,interaction.options.getString("id",true).trim());
    if(!poll) return interaction.reply({embeds:[makeEmbed("Encuesta no encontrada","No existe esa encuesta.",ALERT)],ephemeral:true});
    if(poll.status==="active"&&new Date(poll.ends_at).getTime()<=Date.now()) await closePoll(interaction.guild,poll,"expired");
    const current=await getPoll(interaction.guildId,poll.id);
    return interaction.reply({embeds:[await buildPollEmbed(current)],ephemeral:true,allowedMentions:{parse:[]}});
  }
  if(!canManage(interaction,config)) return interaction.reply({embeds:[makeEmbed("Acceso restringido","Necesitas permisos de moderación o un rol autorizado.",ALERT)],ephemeral:true});
  if(subcommand==="crear") return createPoll(interaction,config,premium);
  if(subcommand==="historial") {
    const limit=premium?100:20;
    const result=await pool.query("SELECT id,question,status,created_at FROM polls WHERE guild_id=$1 ORDER BY created_at DESC LIMIT $2",[interaction.guildId,limit]);
    const description=(result.rows.map(row=>"**#"+row.id+"** · "+row.question.slice(0,120)+" · "+({active:"Activa",closed:"Cerrada",expired:"Finalizada"})[row.status]+" · <t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":R>").join("\n")||"No hay encuestas en el historial.").slice(0,4000);
    return interaction.reply({embeds:[makeEmbed("📚 Historial de encuestas",description)],ephemeral:true});
  }
  const id=interaction.options.getString("id",true).trim();
  const poll=await getPoll(interaction.guildId,id);
  if(!poll) return interaction.reply({embeds:[makeEmbed("Encuesta no encontrada","No existe esa encuesta.",ALERT)],ephemeral:true});
  if(subcommand==="votantes") {
    if(poll.anonymous) return interaction.reply({embeds:[makeEmbed("Votación anónima","Esta encuesta tiene la identidad de los votantes protegida.")],ephemeral:true});
    const result=await pool.query("SELECT v.user_id,v.option_index FROM poll_votes v WHERE v.poll_id=$1 ORDER BY v.option_index,v.created_at",[poll.id]);
    const description=poll.options.map((option,index)=>{
      const voters=result.rows.filter(row=>Number(row.option_index)===index);
      const shown=voters.slice(0,2).map(row=>"<@"+row.user_id+">").join(", ");
      return "**"+option.slice(0,80)+"** ("+voters.length+")\n"+(shown||"Sin votos")+(voters.length>2?" y "+(voters.length-2)+" más":"");
    }).join("\n\n").slice(0,4000);
    return interaction.reply({embeds:[makeEmbed("👥 Votantes · Encuesta #"+poll.id,description)],ephemeral:true,allowedMentions:{parse:[]}});
  }
  if(subcommand==="cerrar") {
    if(poll.status!=="active") return interaction.reply({embeds:[makeEmbed("Encuesta cerrada","Esta encuesta ya no está activa.",ALERT)],ephemeral:true});
    await closePoll(interaction.guild,poll,"closed");
    return interaction.reply({embeds:[makeEmbed("Encuesta cerrada","La encuesta **#"+poll.id+"** se ha cerrado.")],ephemeral:true});
  }
}
export async function processPollExpirations(client) {
  if(processingPollExpirations) return 0;
  processingPollExpirations=true;
  try {
    const due=await pool.query("SELECT * FROM polls WHERE status='active' AND ends_at<=NOW() ORDER BY ends_at LIMIT 100");
    for(const poll of due.rows) {
      const guild=client.guilds.cache.get(poll.guild_id);
      if(guild) {
        await closePoll(guild,poll,"expired");
      } else {
        const updated=await pool.query("UPDATE polls SET status='expired',closed_at=NOW() WHERE id=$1 AND status='active' RETURNING id",[poll.id]);
        if(updated.rowCount) await addPollEvent(poll.id,null,"expired",{reason:"guild_unavailable"});
      }
    }
    return due.rowCount;
  } finally {
    processingPollExpirations=false;
  }
}

export async function handlePollsInteraction(interaction) {
  const isCommand=interaction.isChatInputCommand()&&interaction.commandName==="encuesta";
  const isVote=interaction.isStringSelectMenu()&&interaction.customId.startsWith("nexus_poll_vote:");
  if(!isCommand&&!isVote) return;
  if(!interaction.guildId) return interaction.reply({embeds:[makeEmbed("Servidor requerido","Las encuestas solo están disponibles dentro de un servidor.",ALERT)],ephemeral:true});
  const config=configs.get(interaction.guildId)||{enabled:false,channelId:null,staffRoleIds:[],multiSelect:false,anonymousVoting:false};
  const premium=await hasPermanentPremium(interaction.guildId).catch(()=>false);
  try {
    if(isVote) return await handleVote(interaction,config);
    return await staffCommand(interaction,config,premium,interaction.options.getSubcommand());
  } catch(error) {
    console.error("[ENCUESTAS] Error procesando interacción:",error);
    const payload={embeds:[makeEmbed("Error de Encuestas","No se pudo completar la acción. Inténtalo de nuevo.",ALERT)],ephemeral:true};
    if(interaction.deferred||interaction.replied) await interaction.followUp(payload).catch(()=>{});
    else await interaction.reply(payload).catch(()=>{});
  }
}

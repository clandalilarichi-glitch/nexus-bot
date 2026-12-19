import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";

const COLOR=0x5865f2;
const ALERT=0xed4245;
const configs=new Map();
const FREE_CATEGORIES=["general","comunidad","eventos","seguridad","economia","otro"];

export const suggestionsCommandDefinitions=[
  new SlashCommandBuilder()
    .setName("sugerir")
    .setDescription("Envía una propuesta para mejorar el servidor.")
    .addStringOption(option=>option.setName("propuesta").setDescription("Explica tu sugerencia.").setRequired(true).setMaxLength(2000))
    .addStringOption(option=>option.setName("categoria").setDescription("Categoría de la propuesta.").setMaxLength(50))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("sugerencias")
    .setDescription("Consulta y gestiona las sugerencias del servidor.")
    .addSubcommand(sub=>sub.setName("listar").setDescription("Consulta las sugerencias.")
      .addStringOption(option=>option.setName("estado").setDescription("Filtra por estado.")
        .addChoices({name:"Pendientes",value:"pending"},{name:"En revisión",value:"review"},{name:"Aceptadas",value:"accepted"},{name:"Rechazadas",value:"rejected"},{name:"Implementadas",value:"implemented"},{name:"Cerradas",value:"closed"})))
    .addSubcommand(sub=>sub.setName("ver").setDescription("Consulta una sugerencia por ID.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la sugerencia.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("revisar").setDescription("Marca una sugerencia como en revisión.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la sugerencia.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("aceptar").setDescription("Acepta una sugerencia.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la sugerencia.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("rechazar").setDescription("Rechaza una sugerencia.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la sugerencia.").setRequired(true))
      .addStringOption(option=>option.setName("motivo").setDescription("Motivo del rechazo.").setRequired(true).setMaxLength(1000)))
    .addSubcommand(sub=>sub.setName("implementar").setDescription("Marca una sugerencia como implementada.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la sugerencia.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("cerrar").setDescription("Cierra una sugerencia.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la sugerencia.").setRequired(true))
      .addStringOption(option=>option.setName("motivo").setDescription("Motivo del cierre.").setMaxLength(1000)))
    .addSubcommand(sub=>sub.setName("estadisticas").setDescription("Consulta las estadísticas de sugerencias."))
    .toJSON()
];

function makeEmbed(title,description,color=COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({text:"NEXUS BOT · Sugerencias"}).setTimestamp();
}
function validId(value) { return typeof value==="string"&&/^\d{17,20}$/.test(value); }
function cleanCategories(value) {
  if(!Array.isArray(value)) return [];
  return [...new Set(value.map(item=>String(item).trim().toLowerCase()).filter(item=>item.length>=2&&item.length<=40))].slice(0,30);
}

export function setSuggestionsConfig(guildId,config,updatedAt) {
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
    anonymousSuggestions:premium.anonymous_suggestions===true,
    customCategories:cleanCategories(premium.custom_categories),
    autoCloseNegativeVotes:premium.auto_close_negative_votes===true,
    negativeVoteThreshold:Number.isInteger(premium.negative_vote_threshold)?Math.min(1000,Math.max(3,premium.negative_vote_threshold)):10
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
function statusLabel(status) {
  return ({pending:"Pendiente",review:"En revisión",accepted:"Aceptada",rejected:"Rechazada",implemented:"Implementada",closed:"Cerrada"})[status]||status;
}
function normalizeCategory(value,config,premium) {
  const category=String(value||"general").trim().toLowerCase();
  if(FREE_CATEGORIES.includes(category)) return category;
  if(premium&&config.customCategories.includes(category)) return category;
  return null;
}
async function addEvent(suggestionId,actorId,eventType,details={}) {
  await pool.query("INSERT INTO suggestion_events(suggestion_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",[suggestionId,actorId||null,eventType,JSON.stringify(details)]);
}
async function getSuggestion(guildId,id) {
  if(!/^\d{1,20}$/.test(id||"")) return null;
  const result=await pool.query("SELECT * FROM suggestions WHERE guild_id=$1 AND id=$2",[guildId,id]);
  return result.rows[0]||null;
}
async function getVoteCounts(suggestionId) {
  const result=await pool.query("SELECT COUNT(*) FILTER (WHERE vote=1)::int AS upvotes,COUNT(*) FILTER (WHERE vote=-1)::int AS downvotes FROM suggestion_votes WHERE suggestion_id=$1",[suggestionId]);
  return result.rows[0]||{upvotes:0,downvotes:0};
}
async function buildSuggestionEmbed(suggestion,config,premium) {
  const counts=await getVoteCounts(suggestion.id);
  const embed=makeEmbed("💡 Sugerencia #"+suggestion.id+" · "+statusLabel(suggestion.status),suggestion.content.slice(0,4000),suggestion.status==="rejected"?ALERT:suggestion.status==="implemented"?0x57f287:COLOR);
  embed.addFields({name:"Categoría",value:suggestion.category,inline:true},{name:"Votos positivos",value:String(counts.upvotes),inline:true},{name:"Votos negativos",value:String(counts.downvotes),inline:true});
  if(!suggestion.is_anonymous) embed.addFields({name:"Propuesta por",value:"<@"+suggestion.author_id+">",inline:true});
  if(suggestion.decision_reason) embed.addFields({name:"Nota del equipo",value:suggestion.decision_reason.slice(0,1024),inline:false});
  return embed;
}
function voteRow(suggestionId,upvotes,downvotes,status) {
  const disabled=["accepted","rejected","implemented","closed"].includes(status);
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_suggestion_up:"+suggestionId).setLabel("👍 "+upvotes).setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId("nexus_suggestion_down:"+suggestionId).setLabel("👎 "+downvotes).setStyle(ButtonStyle.Danger).setDisabled(disabled)
  );
}
async function refreshSuggestionMessage(guild,suggestion,config,premium) {
  if(!suggestion.channel_id||!suggestion.message_id) return;
  const channel=await guild.channels.fetch(suggestion.channel_id).catch(()=>null);
  if(!channel?.isTextBased()) return;
  const message=await channel.messages.fetch(suggestion.message_id).catch(()=>null);
  if(!message) return;
  const counts=await getVoteCounts(suggestion.id);
  const suggestionEmbed=await buildSuggestionEmbed(suggestion,config,premium);
  await message.edit({embeds:[suggestionEmbed],components:[voteRow(suggestion.id,counts.upvotes,counts.downvotes,suggestion.status)],allowedMentions:{parse:[]}}).catch(error=>console.error("[SUGERENCIAS] No se pudo actualizar el embed:",error));
}

async function submitSuggestion(interaction,config,premium) {
  if(!config.enabled) return interaction.reply({embeds:[makeEmbed("Módulo desactivado","Activa Sugerencias desde NEXUS CONTROL.",ALERT)],ephemeral:true});
  if(!config.channelId) return interaction.reply({embeds:[makeEmbed("Canal sin configurar","Selecciona un canal para publicar las sugerencias.",ALERT)],ephemeral:true});
  const content=interaction.options.getString("propuesta",true).trim();
  if(content.length<10) return interaction.reply({embeds:[makeEmbed("Propuesta demasiado corta","Explica tu sugerencia con al menos 10 caracteres.",ALERT)],ephemeral:true});
  const category=normalizeCategory(interaction.options.getString("categoria"),config,premium);
  if(!category) return interaction.reply({embeds:[makeEmbed("Categoría no válida","Categorías disponibles: "+[...FREE_CATEGORIES,...(premium?config.customCategories:[])].join(", ")+".",ALERT)],ephemeral:true});
  const rate=await pool.query("SELECT COUNT(*)::int AS total FROM suggestions WHERE guild_id=$1 AND author_id=$2 AND created_at>NOW()-INTERVAL '1 hour'",[interaction.guildId,interaction.user.id]);
  const limit=premium?10:3;
  if(rate.rows[0]?.total>=limit) return interaction.reply({embeds:[makeEmbed("Límite alcanzado","Puedes enviar hasta "+limit+" sugerencias por hora.",ALERT)],ephemeral:true});
  const channel=await interaction.guild.channels.fetch(config.channelId).catch(()=>null);
  const botMember=interaction.guild.members.me;
  if(!channel?.isTextBased()||!botMember||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)) return interaction.reply({embeds:[makeEmbed("Canal no disponible","El bot no puede publicar embeds en el canal configurado.",ALERT)],ephemeral:true});
  const saved=await pool.query("INSERT INTO suggestions(guild_id,author_id,category,content,is_anonymous) VALUES($1,$2,$3,$4,$5) RETURNING *",[interaction.guildId,interaction.user.id,category,content,premium&&config.anonymousSuggestions]);
  const suggestion=saved.rows[0];
  let posted=null;
  try {
    await addEvent(suggestion.id,interaction.user.id,"created",{category});
    const counts=await getVoteCounts(suggestion.id);
    posted=await channel.send({embeds:[await buildSuggestionEmbed(suggestion,config,premium)],components:[voteRow(suggestion.id,counts.upvotes,counts.downvotes,suggestion.status)],allowedMentions:{parse:[]}});
    const linked=await pool.query("UPDATE suggestions SET channel_id=$2,message_id=$3,updated_at=NOW() WHERE id=$1 RETURNING id",[suggestion.id,channel.id,posted.id]);
    if(!linked.rowCount) throw new Error("No se pudo vincular el mensaje a la sugerencia.");
  } catch(error) {
    if(posted) await posted.delete().catch(()=>{});
    await pool.query("DELETE FROM suggestions WHERE id=$1",[suggestion.id]).catch(()=>{});
    console.error("[SUGERENCIAS] No se pudo publicar la sugerencia:",error);
    return interaction.reply({embeds:[makeEmbed("No se pudo publicar","No se pudo enviar la sugerencia al canal configurado. Comprueba los permisos del bot.",ALERT)],ephemeral:true});
  }
  return interaction.reply({embeds:[makeEmbed("Sugerencia enviada","Tu propuesta se ha publicado correctamente.\\n**Referencia:** #"+suggestion.id)],ephemeral:true});
}

async function handleVote(interaction,config,premium) {
  const [prefix,id]=interaction.customId.split(":");
  const action=prefix.endsWith("_up")?"up":"down";
  const vote=action==="up"?1:-1;
  const db=await pool.connect();
  let suggestion=null;
  let newVote=vote;
  try {
    await db.query("BEGIN");
    const found=await db.query("SELECT * FROM suggestions WHERE guild_id=$1 AND id=$2 FOR UPDATE",[interaction.guildId,id]);
    suggestion=found.rows[0]||null;
    if(!suggestion) {
      await db.query("ROLLBACK");
      return interaction.reply({embeds:[makeEmbed("Sugerencia no encontrada","No existe esa sugerencia.",ALERT)],ephemeral:true});
    }
    if(!config.enabled) {
      await db.query("ROLLBACK");
      return interaction.reply({embeds:[makeEmbed("Votaciones desactivadas","El módulo Sugerencias está desactivado en este servidor.",ALERT)],ephemeral:true});
    }
    if(["accepted","rejected","implemented","closed"].includes(suggestion.status)) {
      await db.query("ROLLBACK");
      return interaction.reply({embeds:[makeEmbed("Votación cerrada","Esta sugerencia ya no admite votos.",ALERT)],ephemeral:true});
    }
    if(suggestion.author_id===interaction.user.id) {
      await db.query("ROLLBACK");
      return interaction.reply({embeds:[makeEmbed("No puedes votar tu propuesta","Puedes consultar el estado, pero no votar tu propia sugerencia.",ALERT)],ephemeral:true});
    }
    const existing=await db.query("SELECT vote FROM suggestion_votes WHERE suggestion_id=$1 AND user_id=$2 FOR UPDATE",[suggestion.id,interaction.user.id]);
    if(existing.rows[0]?.vote===vote) {
      await db.query("DELETE FROM suggestion_votes WHERE suggestion_id=$1 AND user_id=$2",[suggestion.id,interaction.user.id]);
      newVote=0;
    } else {
      await db.query("INSERT INTO suggestion_votes(suggestion_id,user_id,vote) VALUES($1,$2,$3) ON CONFLICT(suggestion_id,user_id) DO UPDATE SET vote=EXCLUDED.vote,updated_at=NOW()",[suggestion.id,interaction.user.id,vote]);
    }
    await db.query("COMMIT");
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {
    db.release();
  }
  await addEvent(suggestion.id,interaction.user.id,"voted",{vote:newVote});
  let current=await getSuggestion(interaction.guildId,id);
  const counts=await getVoteCounts(suggestion.id);
  if(premium&&config.autoCloseNegativeVotes&&counts.downvotes>=config.negativeVoteThreshold&&["pending","review"].includes(current.status)) {
    const updated=await pool.query("UPDATE suggestions SET status='closed',decision_reason='Cierre automático por alcanzar el umbral de votos negativos.',closed_at=NOW(),updated_at=NOW() WHERE id=$1 AND status IN ('pending','review') RETURNING *",[suggestion.id]);
    if(updated.rowCount) await addEvent(suggestion.id,null,"closed",{automatic:true,downvotes:counts.downvotes});
  }
  current=await getSuggestion(interaction.guildId,id);
  await refreshSuggestionMessage(interaction.guild,current,config,premium);
  return interaction.reply({embeds:[makeEmbed("Voto registrado",newVote===0?"Has retirado tu voto.":newVote===1?"Has votado a favor.":"Has votado en contra.")],ephemeral:true});
}

async function staffCommand(interaction,config,premium,subcommand) {
  if(!canManage(interaction,config)) return interaction.reply({embeds:[makeEmbed("Acceso restringido","Necesitas permisos de moderación o un rol de gestión de sugerencias.",ALERT)],ephemeral:true});
  if(subcommand==="listar") {
    const status=interaction.options.getString("estado");
    const limit=premium?50:15;
    const result=await pool.query("SELECT id,author_id,category,status,created_at,is_anonymous FROM suggestions WHERE guild_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT $3",[interaction.guildId,status,limit]);
    const description=(result.rows.map(row=>"**#"+row.id+"** · "+row.category+" · "+statusLabel(row.status)+" · "+(row.is_anonymous?"Anónima":"<@"+row.author_id+">")+" · <t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":R>").join("\n")||"No hay sugerencias para ese filtro.").slice(0,4000);
    return interaction.reply({embeds:[makeEmbed("📋 Sugerencias",description)],ephemeral:true,allowedMentions:{parse:[]}});
  }
  if(subcommand==="estadisticas") {
    const result=await pool.query("SELECT status,COUNT(*)::int AS total FROM suggestions WHERE guild_id=$1 GROUP BY status",[interaction.guildId]);
    let description=result.rows.map(row=>"**"+statusLabel(row.status)+"**: "+row.total).join("\n")||"Todavía no hay sugerencias.";
    const votes=await pool.query("SELECT COUNT(*) FILTER(WHERE v.vote=1)::int AS upvotes,COUNT(*) FILTER(WHERE v.vote=-1)::int AS downvotes FROM suggestion_votes v JOIN suggestions s ON s.id=v.suggestion_id WHERE s.guild_id=$1",[interaction.guildId]);
    description+="\n\n**Votos positivos:** "+(votes.rows[0]?.upvotes||0)+"\n**Votos negativos:** "+(votes.rows[0]?.downvotes||0);
    if(premium) {
      const categories=await pool.query("SELECT category,COUNT(*)::int AS total FROM suggestions WHERE guild_id=$1 GROUP BY category ORDER BY total DESC LIMIT 20",[interaction.guildId]);
      description+="\n\n**Por categoría**\n"+categories.rows.map(row=>row.category+": "+row.total).join("\n");
    }
    return interaction.reply({embeds:[makeEmbed("📊 Estadísticas de sugerencias",description)],ephemeral:true});
  }
  const id=interaction.options.getString("id",true).trim();
  const suggestion=await getSuggestion(interaction.guildId,id);
  if(!suggestion) return interaction.reply({embeds:[makeEmbed("Sugerencia no encontrada","No existe una sugerencia con ese ID.",ALERT)],ephemeral:true});
  if(subcommand==="ver") return interaction.reply({embeds:[await buildSuggestionEmbed(suggestion,config,premium)],ephemeral:true,allowedMentions:{parse:[]}});
  const transition={
    revisar:{status:"review",event:"review",title:"Sugerencia en revisión"},
    aceptar:{status:"accepted",event:"accepted",title:"Sugerencia aceptada"},
    rechazar:{status:"rejected",event:"rejected",title:"Sugerencia rechazada"},
    implementar:{status:"implemented",event:"implemented",title:"Sugerencia implementada"},
    cerrar:{status:"closed",event:"closed",title:"Sugerencia cerrada"}
  }[subcommand];
  if(!transition) return;
  const reason=interaction.options.getString("motivo")?.trim()||null;
  if(subcommand==="rechazar"&&(!reason||reason.length<3)) return interaction.reply({embeds:[makeEmbed("Motivo obligatorio","Explica el motivo del rechazo con al menos 3 caracteres.",ALERT)],ephemeral:true});
  if(["rejected","implemented","closed"].includes(suggestion.status) || suggestion.status==="accepted"&&!["implementar","cerrar"].includes(subcommand)) return interaction.reply({embeds:[makeEmbed("Sugerencia cerrada","Esta sugerencia ya tiene un estado final para esa acción.",ALERT)],ephemeral:true});
  const updated=await pool.query("UPDATE suggestions SET status=$2,decision_reason=$3,decided_by=$4,closed_at=CASE WHEN $2 IN ('rejected','implemented','closed') THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1 AND status=$5 RETURNING *",[suggestion.id,transition.status,reason,interaction.user.id,suggestion.status]);
  if(!updated.rowCount) return interaction.reply({embeds:[makeEmbed("Sugerencia actualizada","Otro moderador ha cambiado esta sugerencia antes que tú.",ALERT)],ephemeral:true});
  await addEvent(suggestion.id,interaction.user.id,transition.event,{reason});
  await refreshSuggestionMessage(interaction.guild,updated.rows[0],config,premium);
  return interaction.reply({embeds:[makeEmbed(transition.title,"Se ha actualizado la sugerencia **#"+suggestion.id+"**.")],ephemeral:true});
}

export async function handleSuggestionsInteraction(interaction) {
  const isSubmit=interaction.isChatInputCommand()&&interaction.commandName==="sugerir";
  const isStaff=interaction.isChatInputCommand()&&interaction.commandName==="sugerencias";
  const isVote=interaction.isButton()&&interaction.customId.startsWith("nexus_suggestion_");
  if(!isSubmit&&!isStaff&&!isVote) return;
  if(!interaction.guildId) return interaction.reply({embeds:[makeEmbed("Servidor requerido","Sugerencias solo funciona dentro de un servidor.",ALERT)],ephemeral:true});
  const config=configs.get(interaction.guildId)||{enabled:false,channelId:null,staffRoleIds:[],anonymousSuggestions:false,customCategories:[],autoCloseNegativeVotes:false,negativeVoteThreshold:10};
  const premium=await hasPermanentPremium(interaction.guildId).catch(()=>false);
  try {
    if(isSubmit) return await submitSuggestion(interaction,config,premium);
    if(isStaff) return await staffCommand(interaction,config,premium,interaction.options.getSubcommand());
    if(isVote) return await handleVote(interaction,config,premium);
  } catch(error) {
    console.error("[SUGERENCIAS] Error procesando interacción:",error);
    const payload={embeds:[makeEmbed("Error de Sugerencias","No se pudo completar la acción. Inténtalo de nuevo.",ALERT)],ephemeral:true};
    if(interaction.deferred||interaction.replied) await interaction.followUp(payload).catch(()=>{});
    else await interaction.reply(payload).catch(()=>{});
  }
}

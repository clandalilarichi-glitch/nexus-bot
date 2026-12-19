import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder,
  TextInputBuilder, TextInputStyle, PermissionFlagsBits, SlashCommandBuilder
} from "discord.js";
import { pool } from "../database/database.js";

const DEFAULT_EMBED = {
  title: "🤝 Solicitud de afiliación",
  description: "¿Quieres afiliar tu comunidad con nosotros? Completa la solicitud y nuestro equipo la revisará.",
  color: "#397de8", image_url: "", thumbnail_url: "", footer: "NEXUS BOT · AFILIACIONES"
};
const validId = value => /^\d{17,20}$/.test(String(value || ""));
const safeColor = value => /^#[0-9a-f]{6}$/i.test(String(value || "")) ? Number.parseInt(value.slice(1),16) : 0x397de8;
const makeEmbed = (title, description, config = {}) => {
  const c = { ...DEFAULT_EMBED, ...(config || {}) };
  const embed = new EmbedBuilder().setColor(safeColor(c.color))
    .setTitle(String(title || c.title).slice(0,256))
    .setDescription(String(description || c.description).slice(0,4000));
  if (c.image_url) embed.setImage(c.image_url);
  if (c.thumbnail_url) embed.setThumbnail(c.thumbnail_url);
  if (c.footer) embed.setFooter({ text: String(c.footer).slice(0,2048) });
  return embed;
};
const reply = (title, description, color = "#397de8") => ({
  embeds: [makeEmbed(title, description, { color, footer: "NEXUS BOT · AFILIACIONES" })],
  ephemeral: true
});
async function getConfig(guildId) {
  return (await pool.query("SELECT * FROM affiliations_settings WHERE guild_id=$1", [guildId])).rows[0] || null;
}
async function canManage(i, config) {
  if (i.user.id === i.guild.ownerId) return true;
  const member = await i.guild.members.fetch(i.user.id).catch(() => null);
  return !!member && (member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    (config?.staff_role_ids || []).some(id => member.roles.cache.has(id)));
}
const panelComponents = () => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("nexus_affiliation_apply").setLabel("Solicitar afiliación").setEmoji("🤝").setStyle(ButtonStyle.Primary)
)];
const reviewComponents = id => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("nexus_affiliation_approve:"+id).setLabel("Aprobar").setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId("nexus_affiliation_reject:"+id).setLabel("Rechazar").setStyle(ButtonStyle.Danger),
  new ButtonBuilder().setCustomId("nexus_affiliation_info:"+id).setLabel("Solicitar información").setStyle(ButtonStyle.Secondary)
)];
export async function applyAffiliationsControlConfig(guildId, config, updatedAt) {
  const old = (await pool.query("SELECT control_updated_at FROM affiliations_settings WHERE guild_id=$1",[guildId])).rows[0];
  if (old?.control_updated_at && new Date(old.control_updated_at) >= new Date(updatedAt)) return false;
  const roles = Array.isArray(config.staff_role_ids) ? config.staff_role_ids.filter(validId).slice(0,30) : [];
  const embed = { ...DEFAULT_EMBED, ...(config.embed_config || {}) };
  await pool.query(`
    INSERT INTO affiliations_settings
      (guild_id,enabled,request_channel_id,review_channel_id,announcement_channel_id,staff_role_ids,embed_config,premium_options,control_updated_at)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)
    ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,
      request_channel_id=EXCLUDED.request_channel_id,review_channel_id=EXCLUDED.review_channel_id,
      announcement_channel_id=EXCLUDED.announcement_channel_id,staff_role_ids=EXCLUDED.staff_role_ids,
      embed_config=EXCLUDED.embed_config,premium_options=EXCLUDED.premium_options,
      control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()
  `,[guildId,!!config.enabled,config.request_channel_id||null,config.review_channel_id||null,
    config.announcement_channel_id||null,JSON.stringify(roles),JSON.stringify(embed),
    JSON.stringify(config.premium_options||{}),updatedAt]);
  return true;
}
export async function publishAffiliationsPanel(client,guildId) {
  const c=await getConfig(guildId); if(!c) return;
  const guild=await client.guilds.fetch(guildId).catch(()=>null); if(!guild) return;
  const channel=c.request_channel_id?await guild.channels.fetch(c.request_channel_id).catch(()=>null):null;
  if(!c.enabled||!channel?.isTextBased()||channel.isDMBased()){
    if(c.panel_message_id&&channel?.isTextBased()) await channel.messages.fetch(c.panel_message_id).then(m=>m.delete()).catch(()=>{});
    await pool.query("UPDATE affiliations_settings SET panel_message_id=NULL WHERE guild_id=$1",[guildId]); return;
  }
  const embed=makeEmbed(c.embed_config?.title,c.embed_config?.description,c.embed_config);
  let message=c.panel_message_id?await channel.messages.fetch(c.panel_message_id).catch(()=>null):null;
  if(message) await message.edit({embeds:[embed],components:panelComponents()});
  else message=await channel.send({embeds:[embed],components:panelComponents()});
  await pool.query("UPDATE affiliations_settings SET panel_message_id=$2 WHERE guild_id=$1",[guildId,message.id]);
}
async function showApplicationModal(i) {
  const m=new ModalBuilder().setCustomId("nexus_affiliation_application").setTitle("Solicitar afiliación");
  m.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("server_name").setLabel("Nombre del servidor").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("invite_url").setLabel("Enlace de invitación").setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("representative").setLabel("ID Discord del representante").setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("server_id").setLabel("ID del servidor (opcional)").setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("proposal").setLabel("Propuesta de afiliación").setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true))
  );
  await i.showModal(m);
}
async function submitApplication(i) {
  await i.deferReply({ephemeral:true});
  const config=await getConfig(i.guildId);
  if(!config?.enabled){await i.editReply(reply("⚠️ Afiliaciones desactivadas","Este módulo no está disponible en este servidor.","#e0a12b"));return;}
  const name=i.fields.getTextInputValue("server_name").trim();
  const rawInvite=i.fields.getTextInputValue("invite_url").trim();
  const representative=i.fields.getTextInputValue("representative").trim();
  const serverId=i.fields.getTextInputValue("server_id").trim();
  const proposal=i.fields.getTextInputValue("proposal").trim();
  let invite; try{invite=new URL(rawInvite);}catch{invite=null;}
  if(!name||!invite||!["discord.gg","www.discord.gg","discord.com","www.discord.com"].includes(invite.hostname)||
    !validId(representative)||(serverId&&!validId(serverId))||serverId===i.guildId||!proposal){
    await i.editReply(reply("❌ Datos no válidos","Revisa el nombre, invitación, ID del representante y el ID opcional del servidor.","#e05252"));return;
  }
  const duplicate=await pool.query("SELECT id FROM affiliations_applications WHERE guild_id=$1 AND requester_id=$2 AND status='pending' LIMIT 1",[i.guildId,i.user.id]);
  if(duplicate.rowCount){await i.editReply(reply("📨 Solicitud pendiente","Ya tienes una solicitud de afiliación pendiente.","#e0a12b"));return;}
  const recent=await pool.query("SELECT created_at FROM affiliations_applications WHERE guild_id=$1 AND created_at>NOW()-INTERVAL '3 days' ORDER BY created_at DESC LIMIT 1",[i.guildId]);
  if(recent.rowCount){
    const until=Math.floor((new Date(recent.rows[0].created_at).getTime()+3*86400000)/1000);
    await i.editReply(reply("⏳ Cooldown activo","Este servidor podrá enviar otra solicitud <t:"+until+":R>. El intervalo es de 3 días.","#e0a12b"));return;
  }
  const review=config.review_channel_id?await i.guild.channels.fetch(config.review_channel_id).catch(()=>null):null;
  if(!review?.isTextBased()||review.isDMBased()){await i.editReply(reply("⚠️ Falta el canal de revisión","Configura un canal privado de revisión en NEXUS CONTROL.","#e0a12b"));return;}
  const row=(await pool.query(`
    INSERT INTO affiliations_applications(guild_id,requester_id,server_name,invite_url,representative_user_id,server_id,proposal)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *
  `,[i.guildId,i.user.id,name,invite.toString(),representative,serverId||null,proposal])).rows[0];
  try{
    await review.send({embeds:[makeEmbed("📨 Nueva solicitud de afiliación #"+row.id,
      "**Servidor:** "+name+"\n**Invitación:** "+invite.toString()+"\n**Representante:** <@"+representative+">\n**ID servidor:** "+(serverId||"No indicado")+"\n\n**Propuesta:**\n"+proposal,config.embed_config)],
      components:reviewComponents(row.id),allowedMentions:{parse:[],users:[representative]}});
    await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'submitted',$3::jsonb)",[row.id,i.user.id,JSON.stringify({reviewChannelId:review.id})]);
    await i.editReply(reply("✅ Solicitud enviada","Tu solicitud de afiliación se ha enviado al equipo para su revisión."));
  }catch(error){
    await pool.query("DELETE FROM affiliations_applications WHERE id=$1",[row.id]);
    console.error("[AFILIACIONES] No se pudo enviar la solicitud:",error);
    await i.editReply(reply("⚠️ No se pudo enviar","Comprueba los permisos del bot en el canal de revisión.","#e05252"));
  }
}
async function reviewAction(i,id,action) {
  await i.deferReply({ephemeral:true});
  const config=await getConfig(i.guildId);
  if(!await canManage(i,config)){await i.editReply(reply("🔒 Acceso restringido","No tienes permisos para revisar afiliaciones.","#e05252"));return;}
  const status=action==="approve"?"approved":"rejected";
  const row=(await pool.query("UPDATE affiliations_applications SET status=$3,reviewed_by=$4,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='pending' RETURNING *",[id,i.guildId,status,i.user.id])).rows[0];
  if(!row){await i.editReply(reply("⚠️ Solicitud no disponible","La solicitud ya fue revisada o no existe.","#e0a12b"));return;}
  await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",[id,i.user.id,status,JSON.stringify({})]);
  const embed=makeEmbed(action==="approve"?"✅ Afiliación aprobada":"❌ Afiliación rechazada",
    "**Servidor:** "+row.server_name+"\n**Revisado por:** <@"+i.user.id+">\n**Invitación:** "+row.invite_url,config?.embed_config);
  const channel=config?.announcement_channel_id?await i.guild.channels.fetch(config.announcement_channel_id).catch(()=>null):null;
  if(action==="approve"&&channel?.isTextBased()&&!channel.isDMBased()) await channel.send({embeds:[embed],allowedMentions:{parse:[]}});
  const applicant=await i.client.users.fetch(row.requester_id).catch(()=>null);
  const rep=await i.client.users.fetch(row.representative_user_id).catch(()=>null);
  const notice={embeds:[makeEmbed(action==="approve"?"✅ Afiliación aprobada":"❌ Afiliación rechazada",
    "La solicitud para **"+row.server_name+"** en **"+i.guild.name+"** ha sido "+(action==="approve"?"aprobada.":"rechazada."),config?.embed_config)]};
  await applicant?.send(notice).catch(()=>{});
  if(rep&&rep.id!==applicant?.id) await rep.send(notice).catch(()=>{});
  await i.message.edit({embeds:[embed],components:[]}).catch(()=>{});
  await i.editReply(reply("✅ Revisión completada","La solicitud #"+id+" ha sido "+(action==="approve"?"aprobada.":"rechazada.")));
}
async function showInfoModal(i,id){
  const m=new ModalBuilder().setCustomId("nexus_affiliation_info_modal:"+id).setTitle("Solicitar información");
  m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("message").setLabel("Información adicional necesaria").setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)));
  await i.showModal(m);
}
async function submitInfo(i,id){
  await i.deferReply({ephemeral:true});
  const c=await getConfig(i.guildId);if(!await canManage(i,c)){await i.editReply(reply("🔒 Acceso restringido","No tienes permisos.","#e05252"));return;}
  const row=(await pool.query("SELECT * FROM affiliations_applications WHERE id=$1 AND guild_id=$2 AND status='pending'",[id,i.guildId])).rows[0];
  if(!row){await i.editReply(reply("⚠️ Solicitud no disponible","No existe una solicitud pendiente con ese ID.","#e0a12b"));return;}
  const message=i.fields.getTextInputValue("message").trim();
  const user=await i.client.users.fetch(row.requester_id).catch(()=>null);
  await user?.send({embeds:[makeEmbed("📨 Información adicional solicitada","El equipo de **"+i.guild.name+"** necesita más información para tu solicitud #"+id+":\n\n"+message,c?.embed_config)]}).catch(()=>{});
  await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'information_requested',$3::jsonb)",[id,i.user.id,JSON.stringify({message})]);
  await i.editReply(reply("✅ Solicitud enviada","Se ha enviado el mensaje al solicitante."));
}
const date = value => new Date(value).toLocaleDateString("es-ES",{dateStyle:"medium"});
async function managementCommand(i){
  await i.deferReply({ephemeral:true});
  const c=await getConfig(i.guildId);if(!await canManage(i,c)){await i.editReply(reply("🔒 Acceso restringido","Solo el propietario, administradores o el equipo autorizado pueden gestionar Afiliaciones.","#e05252"));return;}
  const sub=i.options.getSubcommand();
  if(sub==="activas"||sub==="historial"){
    const limit=i.options.getInteger("limite")||10;
    const where=sub==="activas"?"AND status='approved'":"";
    const rows=(await pool.query("SELECT id,server_name,status,created_at,updated_at,end_reason FROM affiliations_applications WHERE guild_id=$1 "+where+" ORDER BY updated_at DESC LIMIT $2",[i.guildId,limit])).rows;
    await i.editReply({embeds:[makeEmbed(sub==="activas"?"🤝 Afiliaciones activas":"📚 Historial de afiliaciones",rows.length?rows.map(r=>"**#"+r.id+" · "+r.server_name+"** — "+r.status+" · "+date(r.updated_at||r.created_at)+(r.end_reason?"\nMotivo: "+r.end_reason:"")).join("\n\n"):"No hay registros.",c?.embed_config)]});return;
  }
  if(sub==="estadisticas"){
    const r=(await pool.query("SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE status='pending')::int pending,COUNT(*) FILTER(WHERE status='approved')::int approved,COUNT(*) FILTER(WHERE status='rejected')::int rejected,COUNT(*) FILTER(WHERE status='closed')::int closed FROM affiliations_applications WHERE guild_id=$1",[i.guildId])).rows[0];
    await i.editReply({embeds:[makeEmbed("📊 Estadísticas de Afiliaciones","Resumen de solicitudes.",c?.embed_config).addFields(
      {name:"Total",value:String(r.total),inline:true},{name:"Pendientes",value:String(r.pending),inline:true},
      {name:"Aprobadas",value:String(r.approved),inline:true},{name:"Rechazadas",value:String(r.rejected),inline:true},
      {name:"Cerradas",value:String(r.closed),inline:true})]});return;
  }
  if(sub==="cerrar"){
    const id=i.options.getString("id",true),reason=i.options.getString("motivo",true).trim();
    const row=(await pool.query("UPDATE affiliations_applications SET status='closed',end_reason=$3,closed_at=NOW(),reviewed_by=$4,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='approved' RETURNING *",[id,i.guildId,reason,i.user.id])).rows[0];
    if(!row){await i.editReply(reply("⚠️ No encontrada","No existe una afiliación aprobada con ese ID.","#e0a12b"));return;}
    await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'closed',$3::jsonb)",[id,i.user.id,JSON.stringify({reason})]);
    const ch=c?.announcement_channel_id?await i.guild.channels.fetch(c.announcement_channel_id).catch(()=>null):null;
    if(ch?.isTextBased()&&!ch.isDMBased()) await ch.send({embeds:[makeEmbed("⛔ Afiliación finalizada: "+row.server_name,"**Motivo:** "+reason,c?.embed_config)],allowedMentions:{parse:[]}});
    const user=await i.client.users.fetch(row.requester_id).catch(()=>null);await user?.send({embeds:[makeEmbed("⛔ Afiliación finalizada","La afiliación con **"+i.guild.name+"** ha finalizado.\n**Motivo:** "+reason,c?.embed_config)]}).catch(()=>{});
    await i.editReply(reply("✅ Afiliación finalizada","La afiliación #"+id+" se ha cerrado."));
  }
}
export const affiliationsCommandDefinitions=[new SlashCommandBuilder().setName("afiliaciones").setDescription("Gestionar las afiliaciones del servidor.")
  .addSubcommand(s=>s.setName("activas").setDescription("Consultar afiliaciones aprobadas."))
  .addSubcommand(s=>s.setName("historial").setDescription("Consultar solicitudes y afiliaciones.").addIntegerOption(o=>o.setName("limite").setDescription("Registros (1 a 20).").setMinValue(1).setMaxValue(20)))
  .addSubcommand(s=>s.setName("estadisticas").setDescription("Ver estadísticas de Afiliaciones."))
  .addSubcommand(s=>s.setName("cerrar").setDescription("Cerrar una afiliación aprobada.").addStringOption(o=>o.setName("id").setDescription("ID interno.").setRequired(true)).addStringOption(o=>o.setName("motivo").setDescription("Motivo del cierre.").setRequired(true).setMaxLength(1000)))
].map(c=>c.toJSON());
export async function handleAffiliationsInteraction(i){
 try{
  if(i.isChatInputCommand()&&i.commandName==="afiliaciones"){await managementCommand(i);return;}
  if(i.isButton()&&i.customId==="nexus_affiliation_apply"){const c=await getConfig(i.guildId);if(!c?.enabled)return i.reply(reply("⚠️ No disponible","Afiliaciones está desactivado.","#e0a12b"));await showApplicationModal(i);return;}
  if(i.isModalSubmit()&&i.customId==="nexus_affiliation_application"){await submitApplication(i);return;}
  if(i.isButton()&&i.customId.startsWith("nexus_affiliation_info:")){const id=i.customId.split(":")[1];const c=await getConfig(i.guildId);if(!await canManage(i,c))return i.reply(reply("🔒 Acceso restringido","No tienes permisos.","#e05252"));await showInfoModal(i,id);return;}
  if(i.isModalSubmit()&&i.customId.startsWith("nexus_affiliation_info_modal:")){await submitInfo(i,i.customId.split(":")[1]);return;}
  if(i.isButton()&&i.customId.startsWith("nexus_affiliation_approve:")){await reviewAction(i,i.customId.split(":")[1],"approve");return;}
  if(i.isButton()&&i.customId.startsWith("nexus_affiliation_reject:")){await reviewAction(i,i.customId.split(":")[1],"reject");return;}
 }catch(error){console.error("[AFILIACIONES] Error:",error);const p=reply("⚠️ No se pudo completar la acción","Comprueba los permisos del bot y vuelve a intentarlo.","#e05252");if(i.deferred||i.replied)await i.followUp(p).catch(()=>{});else await i.reply(p).catch(()=>{});}
}

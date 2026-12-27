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
async function hasPermanentPremium(guildId) {
  const result=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]?.premium_status==="premium_permanent";
}
async function canManage(i, config) {
  if (i.user.id === i.guild.ownerId) return true;
  const member = await i.guild.members.fetch(i.user.id).catch(() => null);
  return !!member && (member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    member.roles.cache.has("1569131326018293845") || (config?.staff_role_ids || []).some(id => member.roles.cache.has(id)));
}
const panelComponents = () => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("nexus_affiliation_apply").setLabel("Solicitar afiliación").setEmoji("🤝").setStyle(ButtonStyle.Primary)
)];
const reviewComponents = (id, side = "requester") => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("nexus_affiliation_approve:"+id+":"+side).setLabel("Aprobar").setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId("nexus_affiliation_reject:"+id+":"+side).setLabel("Rechazar").setStyle(ButtonStyle.Danger),
  new ButtonBuilder().setCustomId("nexus_affiliation_info:"+id+":"+side).setLabel("Solicitar información").setStyle(ButtonStyle.Secondary)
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
export async function handleAffiliationMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system ||
      !/^solicito\s+afiliaci[oó]n\b/i.test(message.content.trim())) return;
  const config = await getConfig(message.guildId);
  if (!config?.enabled || message.channelId !== config.request_channel_id) return;
  const embedConfig = config.embed_config || DEFAULT_EMBED;
  const description = [embedConfig.description || DEFAULT_EMBED.description,
    "Antes de solicitar una afiliación, pasa por <#1569126692872659035> y comprueba que cumples los requisitos. Si los cumples, pulsa **Solicitar afiliación** y envía la plantilla del servidor. El equipo autorizado revisará tu solicitud."].join("\n\n");
  await message.reply({
    content: "@here <@&1569131326018293845>",
    embeds: [makeEmbed(embedConfig.title || "🤝 Solicitud de afiliación", description, embedConfig)],
    components: panelComponents(),
    allowedMentions: { parse: ["everyone"], roles: ["1569131326018293845"], repliedUser: false }
  });
}

async function updateReviewMessages(client,row,embed) {
  const targets=[
    {guildId:row.guild_id,messageId:row.requester_review_message_id},
    {guildId:row.server_id,messageId:row.partner_review_message_id}
  ];
  for(const target of targets){
    if(!target.guildId||!target.messageId)continue;
    const cfg=await getConfig(target.guildId);
    if(!cfg?.review_channel_id)continue;
    const guild=await client.guilds.fetch(target.guildId).catch(()=>null);
    const channel=guild?await guild.channels.fetch(cfg.review_channel_id).catch(()=>null):null;
    if(!channel?.isTextBased()||channel.isDMBased())continue;
    const message=await channel.messages.fetch(target.messageId).catch(()=>null);
    if(message)await message.edit({embeds:[embed],components:[]}).catch(()=>{});
  }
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
  const validInvite=!!invite&&(
    (["discord.gg","www.discord.gg"].includes(invite.hostname)&&invite.pathname.split("/").filter(Boolean).length===1&&/^[A-Za-z0-9-]+$/.test(invite.pathname.slice(1)))||
    (["discord.com","www.discord.com"].includes(invite.hostname)&&invite.pathname.startsWith("/invite/")&&/^[A-Za-z0-9-]+$/.test(invite.pathname.slice(8)))
  );
  if(!name||!validInvite||
    !validId(representative)||(serverId&&!validId(serverId))||serverId===i.guildId||!proposal){
    await i.editReply(reply("❌ Datos no válidos","Revisa el nombre, invitación, ID del representante y el ID opcional del servidor.","#e05252"));return;
  }
  const duplicate=await pool.query("SELECT id FROM affiliations_applications WHERE guild_id=$1 AND status='pending' LIMIT 1",[i.guildId]);
  if(duplicate.rowCount){await i.editReply(reply("📨 Solicitud pendiente","Ya tienes una solicitud de afiliación pendiente.","#e0a12b"));return;}
  const recent=await pool.query("SELECT created_at FROM affiliations_applications WHERE guild_id=$1 AND created_at>NOW()-INTERVAL '3 days' ORDER BY created_at DESC LIMIT 1",[i.guildId]);
  if(recent.rowCount){
    const until=Math.floor((new Date(recent.rows[0].created_at).getTime()+3*86400000)/1000);
    await i.editReply(reply("⏳ Cooldown activo","Este servidor podrá enviar otra solicitud <t:"+until+":R>. El intervalo es de 3 días.","#e0a12b"));return;
  }
  const review=config.review_channel_id?await i.guild.channels.fetch(config.review_channel_id).catch(()=>null):null;
  if(!review?.isTextBased()||review.isDMBased()){await i.editReply(reply("⚠️ Falta el canal de revisión","Configura un canal privado de revisión en NEXUS CONTROL.","#e0a12b"));return;}
  const partnerGuild=serverId?await i.client.guilds.fetch(serverId).catch(()=>null):null;
  const partnerConfig=partnerGuild?await getConfig(serverId):null;
  const requiresPartnerApproval=!!(partnerGuild&&partnerConfig?.review_channel_id);
  const partnerReview=requiresPartnerApproval?await partnerGuild.channels.fetch(partnerConfig.review_channel_id).catch(()=>null):null;
  if(requiresPartnerApproval&&(!partnerReview?.isTextBased()||partnerReview.isDMBased())){
    await i.editReply(reply("⚠️ Revisión del otro servidor no disponible","El servidor destinatario tiene Afiliaciones activado, pero su canal de revisión no está disponible. Pide que revise su configuración.","#e0a12b"));return;
  }
  const row=(await pool.query(`
    INSERT INTO affiliations_applications(guild_id,requester_id,server_name,invite_url,representative_user_id,server_id,proposal,requires_partner_approval)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *
  `,[i.guildId,i.user.id,name,invite.toString(),representative,serverId||null,proposal,requiresPartnerApproval])).rows[0];
  try{
    const description="**Servidor solicitante:** "+i.guild.name+"\n**Comunidad propuesta:** "+name+"\n**Invitación:** "+invite.toString()+"\n**Representante:** <@"+representative+">\n**ID servidor destinatario:** "+(serverId||"No indicado")+"\n\n**Propuesta:**\n"+proposal;
    if(requiresPartnerApproval){
      const partnerMessage=await partnerReview.send({embeds:[makeEmbed("📨 Solicitud de afiliación recibida #"+row.id,description,partnerConfig.embed_config)],components:reviewComponents(row.id,"partner"),allowedMentions:{parse:[],users:[representative]}});
      await pool.query("UPDATE affiliations_applications SET partner_review_message_id=$2 WHERE id=$1",[row.id,partnerMessage.id]);
    }
    const requesterMessage=await review.send({embeds:[makeEmbed("📨 Nueva solicitud de afiliación #"+row.id,description,config.embed_config)],
      components:reviewComponents(row.id,"requester"),allowedMentions:{parse:[],users:[representative]}});
    await pool.query("UPDATE affiliations_applications SET requester_review_message_id=$2 WHERE id=$1",[row.id,requesterMessage.id]);
    await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'submitted',$3::jsonb)",[row.id,i.user.id,JSON.stringify({reviewChannelId:review.id,partnerGuildId:requiresPartnerApproval?serverId:null,requiresPartnerApproval})]);
    await i.editReply(reply("✅ Solicitud enviada",requiresPartnerApproval?"La solicitud se ha enviado a ambos equipos. Necesita la aprobación de los dos servidores.":"Tu solicitud de afiliación se ha enviado al equipo para su revisión."));
  }catch(error){
    await pool.query("DELETE FROM affiliations_applications WHERE id=$1",[row.id]);
    console.error("[AFILIACIONES] No se pudo enviar la solicitud:",error);
    await i.editReply(reply("⚠️ No se pudo enviar","Comprueba los permisos del bot en los canales de revisión.","#e05252"));
  }
}
async function reviewAction(i,id,action,side="requester") {
  await i.deferReply({ephemeral:true});
  const application=(await pool.query("SELECT * FROM affiliations_applications WHERE id=$1",[id])).rows[0];
  if(!application||application.status!=="pending"){await i.editReply(reply("⚠️ Solicitud no disponible","La solicitud ya fue revisada o no existe.","#e0a12b"));return;}
  const expectedGuild=side==="partner"?application.server_id:application.guild_id;
  if(!expectedGuild||i.guildId!==expectedGuild){await i.editReply(reply("🔒 Solicitud no válida","Esta revisión no corresponde a este servidor.","#e05252"));return;}
  const config=await getConfig(expectedGuild);
  if(!await canManage(i,config)){await i.editReply(reply("🔒 Acceso restringido","No tienes permisos para revisar afiliaciones.","#e05252"));return;}
  if(action==="reject"){
    const row=(await pool.query("UPDATE affiliations_applications SET status='rejected',reviewed_by=$2,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *",[id,i.user.id])).rows[0];
    if(!row){await i.editReply(reply("⚠️ Solicitud no disponible","Otra persona ya ha revisado esta solicitud.","#e0a12b"));return;}
    await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'rejected',$3::jsonb)",[id,i.user.id,JSON.stringify({side,guildId:i.guildId})]);
    const requesterGuild=await i.client.guilds.fetch(row.guild_id).catch(()=>null);
    const requesterConfig=await getConfig(row.guild_id);
    const partnerGuild=row.server_id?await i.client.guilds.fetch(row.server_id).catch(()=>null):null;
    const partnerConfig=row.server_id?await getConfig(row.server_id):null;
    const notice=makeEmbed("❌ Afiliación rechazada","La solicitud de **"+row.server_name+"** ha sido rechazada por el equipo de **"+i.guild.name+"**.",config?.embed_config);
    for(const [g,cfg] of [[requesterGuild,requesterConfig],[partnerGuild,partnerConfig]]){
      const targetChannelId=g?.id===i.guildId?"1586120623632027708":cfg?.announcement_channel_id;const ch=g&&targetChannelId?await g.channels.fetch(targetChannelId).catch(()=>null):null;
      if(ch?.isTextBased()&&!ch.isDMBased())await ch.send({embeds:[notice],allowedMentions:{parse:[]}});
    }
    const applicant=await i.client.users.fetch(row.requester_id).catch(()=>null);
    await applicant?.send({embeds:[notice]}).catch(()=>{});
    await updateReviewMessages(i.client,row,notice);
    await i.message.edit({embeds:[notice],components:[]}).catch(()=>{});
    await i.editReply(reply("✅ Revisión completada","La solicitud #"+id+" ha sido rechazada."));
    return;
  }
  const column=side==="partner"?"partner_approved_by":"requester_approved_by";
  const updated=(await pool.query("UPDATE affiliations_applications SET "+column+"=$2,updated_at=NOW() WHERE id=$1 AND status='pending' AND "+column+" IS NULL RETURNING *",[id,i.user.id])).rows[0];
  if(!updated){await i.editReply(reply("⚠️ Aprobación ya registrada","Este equipo ya había aprobado la solicitud.","#e0a12b"));return;}
  await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'approved_by_server',$3::jsonb)",[id,i.user.id,JSON.stringify({side,guildId:i.guildId})]);
  const complete=!updated.requires_partner_approval||!!(updated.requester_approved_by&&updated.partner_approved_by);
  if(!complete){
    await i.message.edit({components:[]}).catch(()=>{});
    await i.editReply(reply("✅ Aprobación registrada","El equipo de este servidor ha aprobado la solicitud. Falta la aprobación del otro servidor."));
    return;
  }
  const row=(await pool.query("UPDATE affiliations_applications SET status='approved',reviewed_by=$2,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *",[id,i.user.id])).rows[0];
  if(!row){await i.editReply(reply("ℹ️ Solicitud actualizada","La solicitud ya ha completado su revisión."));return;}
  await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'approved',$3::jsonb)",[id,i.user.id,JSON.stringify({bothServers:!!row.requires_partner_approval})]);
  const requesterGuild=await i.client.guilds.fetch(row.guild_id).catch(()=>null);
  const requesterConfig=await getConfig(row.guild_id);
  const partnerGuild=row.server_id?await i.client.guilds.fetch(row.server_id).catch(()=>null):null;
  const embed=makeEmbed("✅ Afiliación aprobada","**Comunidad:** "+row.server_name+"\n**Solicitante:** "+(requesterGuild?.name||"Servidor solicitante")+"\n**Invitación:** "+row.invite_url,config?.embed_config);
  const partnerFinalConfig=row.server_id?await getConfig(row.server_id):null;
  for(const [g,cfg] of [[requesterGuild,requesterConfig],[partnerGuild,partnerFinalConfig]]){
    const targetChannelId=g?.id===i.guildId?"1586120623632027708":cfg?.announcement_channel_id;const ch=g&&targetChannelId?await g.channels.fetch(targetChannelId).catch(()=>null):null;
    if(ch?.isTextBased()&&!ch.isDMBased())await ch.send({embeds:[embed],allowedMentions:{parse:[]}});
  }
  const applicant=await i.client.users.fetch(row.requester_id).catch(()=>null);
  const rep=await i.client.users.fetch(row.representative_user_id).catch(()=>null);
  const notice={embeds:[embed]};
  await applicant?.send(notice).catch(()=>{});
  if(rep&&rep.id!==applicant?.id)await rep.send(notice).catch(()=>{});
  await updateReviewMessages(i.client,row,embed);
  await i.message.edit({embeds:[embed],components:[]}).catch(()=>{});
  await i.editReply(reply("✅ Revisión completada","La afiliación #"+id+" ha sido aprobada"+(row.requires_partner_approval?" por ambos servidores.":".")));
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
  const representative=await i.client.users.fetch(row.representative_user_id).catch(()=>null);
  const notice={embeds:[makeEmbed("📨 Información adicional solicitada","El equipo de **"+i.guild.name+"** necesita más información para tu solicitud #"+id+":\n\n"+message,c?.embed_config)]};
  await user?.send(notice).catch(()=>{});
  if(representative&&representative.id!==user?.id)await representative.send(notice).catch(()=>{});
  await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'information_requested',$3::jsonb)",[id,i.user.id,JSON.stringify({message})]);
  await i.editReply(reply("✅ Solicitud enviada","Se ha enviado el mensaje al solicitante."));
}
const date = value => new Date(value).toLocaleDateString("es-ES",{dateStyle:"medium"});
async function managementCommand(i){
  await i.deferReply({ephemeral:true});
  const c=await getConfig(i.guildId);
  const sub=i.options.getSubcommand();
  if(sub==="responder"){
    const id=i.options.getString("id",true);
    const information=i.options.getString("informacion",true).trim();
    const row=(await pool.query("SELECT * FROM affiliations_applications WHERE id=$1 AND status='pending'",[id])).rows[0];
    const allowedGuilds=row?[row.guild_id,row.server_id].filter(Boolean):[];
    if(!row||!allowedGuilds.includes(i.guildId)||![row.requester_id,row.representative_user_id].includes(i.user.id)){await i.editReply(reply("🔒 Solicitud no disponible","Solo el solicitante o su representante pueden responder desde uno de los servidores participantes.","#e05252"));return;}
    for(const guildId of [...new Set(allowedGuilds)]){
      const targetConfig=await getConfig(guildId);
      const targetGuild=await i.client.guilds.fetch(guildId).catch(()=>null);
      const targetChannel=targetGuild&&targetConfig?.review_channel_id?await targetGuild.channels.fetch(targetConfig.review_channel_id).catch(()=>null):null;
      if(targetChannel?.isTextBased()&&!targetChannel.isDMBased())await targetChannel.send({embeds:[makeEmbed("📩 Información adicional · Solicitud #"+id,"**Servidor:** "+row.server_name+"\n**Respuesta de:** <@"+i.user.id+">\n\n"+information,targetConfig?.embed_config)],allowedMentions:{parse:[]}});
    }
    await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'applicant_response',$3::jsonb)",[id,i.user.id,JSON.stringify({information,guildId:i.guildId})]);
    await i.editReply(reply("✅ Información enviada","Tu respuesta se ha enviado a los equipos que revisan la solicitud."));
    return;
  }
  if(!await canManage(i,c)){await i.editReply(reply("🔒 Acceso restringido","Solo el propietario, administradores o el equipo autorizado pueden gestionar Afiliaciones.","#e05252"));return;}
  if(sub==="activas"||sub==="historial"){
    const limit=i.options.getInteger("limite")||10;
    const status=i.options.getString("estado");
    const search=i.options.getString("buscar")?.trim()||"";
    if((status||search)&&!(await hasPermanentPremium(i.guildId)&&c?.premium_options?.advanced_filters)){
      await i.editReply(reply("🔒 Función PREMIUM","Los filtros avanzados del historial requieren NEXUS BOT PREMIUM y tenerlos activados en NEXUS CONTROL.","#e0a12b"));return;
    }
    const clauses=["guild_id=$1"],values=[i.guildId];
    if(sub==="activas")clauses.push("status='approved'");
    if(status){values.push(status);clauses.push("status=$"+values.length);}
    if(search){values.push("%"+search+"%");clauses.push("server_name ILIKE $"+values.length);}
    values.push(limit);
    const rows=(await pool.query("SELECT id,server_name,status,created_at,updated_at,end_reason FROM affiliations_applications WHERE "+clauses.join(" AND ")+" ORDER BY updated_at DESC LIMIT $"+values.length,values)).rows;
    await i.editReply({embeds:[makeEmbed(sub==="activas"?"🤝 Afiliaciones activas":"📚 Historial de afiliaciones",rows.length?rows.map(r=>"**#"+r.id+" · "+r.server_name+"** — "+r.status+" · "+date(r.updated_at||r.created_at)+(r.end_reason?"\nMotivo: "+r.end_reason:"")).join("\n\n"):"No hay registros.",c?.embed_config)]});return;
  }
  if(sub==="estadisticas"){
    const r=(await pool.query("SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE status='pending')::int pending,COUNT(*) FILTER(WHERE status='approved')::int approved,COUNT(*) FILTER(WHERE status='rejected')::int rejected,COUNT(*) FILTER(WHERE status='closed')::int closed FROM affiliations_applications WHERE guild_id=$1",[i.guildId])).rows[0];
    const embed=makeEmbed("📊 Estadísticas de Afiliaciones","Resumen de solicitudes.",c?.embed_config).addFields(
      {name:"Total",value:String(r.total),inline:true},{name:"Pendientes",value:String(r.pending),inline:true},
      {name:"Aprobadas",value:String(r.approved),inline:true},{name:"Rechazadas",value:String(r.rejected),inline:true},
      {name:"Cerradas",value:String(r.closed),inline:true});
    if(await hasPermanentPremium(i.guildId)&&c?.premium_options?.expanded_stats){
      const extra=(await pool.query("SELECT ROUND(100.0*COUNT(*) FILTER(WHERE status IN ('approved','closed'))/NULLIF(COUNT(*) FILTER(WHERE status<>'pending'),0),1) approval_rate,COUNT(*) FILTER(WHERE created_at>=date_trunc('month',NOW()))::int this_month,ROUND(AVG(EXTRACT(EPOCH FROM (updated_at-created_at))/3600) FILTER(WHERE status<>'pending'),1) avg_hours FROM affiliations_applications WHERE guild_id=$1",[i.guildId])).rows[0];
      embed.addFields({name:"Tasa de aprobación",value:(extra.approval_rate??0)+"%",inline:true},{name:"Solicitudes este mes",value:String(extra.this_month),inline:true},{name:"Tiempo medio de resolución",value:extra.avg_hours===null?"Sin datos":extra.avg_hours+" h",inline:true});
    }
    await i.editReply({embeds:[embed]});return;
  }
  if(sub==="cerrar"){
    const id=i.options.getString("id",true),reason=i.options.getString("motivo",true).trim();
    const row=(await pool.query("UPDATE affiliations_applications SET status='closed',end_reason=$3,closed_at=NOW(),reviewed_by=$4,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='approved' RETURNING *",[id,i.guildId,reason,i.user.id])).rows[0];
    if(!row){await i.editReply(reply("⚠️ No encontrada","No existe una afiliación aprobada con ese ID.","#e0a12b"));return;}
    await pool.query("INSERT INTO affiliations_events(application_id,actor_id,event_type,details) VALUES($1,$2,'closed',$3::jsonb)",[id,i.user.id,JSON.stringify({reason})]);
    const closeEmbed=makeEmbed("⛔ Afiliación finalizada: "+row.server_name,"**Motivo:** "+reason,c?.embed_config);
    const ch=c?.announcement_channel_id?await i.guild.channels.fetch(c.announcement_channel_id).catch(()=>null):null;
    if(ch?.isTextBased()&&!ch.isDMBased())await ch.send({embeds:[closeEmbed],allowedMentions:{parse:[]}});
    const partnerGuild=row.server_id?await i.client.guilds.fetch(row.server_id).catch(()=>null):null;
    const partnerConfig=row.server_id?await getConfig(row.server_id):null;
    const partnerChannel=partnerGuild&&partnerConfig?.announcement_channel_id?await partnerGuild.channels.fetch(partnerConfig.announcement_channel_id).catch(()=>null):null;
    if(partnerChannel?.isTextBased()&&!partnerChannel.isDMBased())await partnerChannel.send({embeds:[closeEmbed],allowedMentions:{parse:[]}});
    const user=await i.client.users.fetch(row.requester_id).catch(()=>null);
    const representative=await i.client.users.fetch(row.representative_user_id).catch(()=>null);
    const notice={embeds:[makeEmbed("⛔ Afiliación finalizada","La afiliación con **"+i.guild.name+"** ha finalizado.\n**Motivo:** "+reason,c?.embed_config)]};
    await user?.send(notice).catch(()=>{});
    if(representative&&representative.id!==user?.id)await representative.send(notice).catch(()=>{});
    await i.editReply(reply("✅ Afiliación finalizada","La afiliación #"+id+" se ha cerrado."));
  }
}
export const affiliationsCommandDefinitions=[new SlashCommandBuilder().setName("afiliaciones").setDescription("Gestionar las afiliaciones del servidor.")
  .addSubcommand(s=>s.setName("activas").setDescription("Consultar afiliaciones aprobadas."))
  .addSubcommand(s=>s.setName("responder").setDescription("Enviar información solicitada sobre una afiliación.")
    .addStringOption(o=>o.setName("id").setDescription("ID interno de la solicitud.").setRequired(true))
    .addStringOption(o=>o.setName("informacion").setDescription("Información adicional para el equipo.").setRequired(true).setMaxLength(1000)))
  .addSubcommand(s=>s.setName("historial").setDescription("Consultar solicitudes y afiliaciones.")
    .addIntegerOption(o=>o.setName("limite").setDescription("Registros (1 a 20).").setMinValue(1).setMaxValue(20))
    .addStringOption(o=>o.setName("estado").setDescription("Filtrar por estado (PREMIUM).").addChoices({name:"Pendiente",value:"pending"},{name:"Aprobada",value:"approved"},{name:"Rechazada",value:"rejected"},{name:"Cerrada",value:"closed"}))
    .addStringOption(o=>o.setName("buscar").setDescription("Buscar por nombre (PREMIUM).").setMaxLength(100)))
  .addSubcommand(s=>s.setName("estadisticas").setDescription("Ver estadísticas de Afiliaciones."))
  .addSubcommand(s=>s.setName("cerrar").setDescription("Cerrar una afiliación aprobada.").addStringOption(o=>o.setName("id").setDescription("ID interno.").setRequired(true)).addStringOption(o=>o.setName("motivo").setDescription("Motivo del cierre.").setRequired(true).setMaxLength(1000)))
].map(c=>c.toJSON());
export async function handleAffiliationsInteraction(i){
 try{
  if(i.isChatInputCommand()&&i.commandName==="afiliaciones"){await managementCommand(i);return;}
  if(i.isButton()&&i.customId==="nexus_affiliation_apply"){const c=await getConfig(i.guildId);if(!c?.enabled)return i.reply(reply("⚠️ No disponible","Afiliaciones está desactivado.","#e0a12b"));await showApplicationModal(i);return;}
  if(i.isModalSubmit()&&i.customId==="nexus_affiliation_application"){await submitApplication(i);return;}
  if(i.isButton()&&i.customId.startsWith("nexus_affiliation_info:")){const [,id,side="requester"]=i.customId.split(":");const app=(await pool.query("SELECT * FROM affiliations_applications WHERE id=$1",[id])).rows[0];const target=side==="partner"?app?.server_id:app?.guild_id;const c=target?await getConfig(target):null;if(!app||i.guildId!==target||!await canManage(i,c))return i.reply(reply("🔒 Acceso restringido","No tienes permisos.","#e05252"));await showInfoModal(i,id);return;}
  if(i.isModalSubmit()&&i.customId.startsWith("nexus_affiliation_info_modal:")){await submitInfo(i,i.customId.split(":")[1]);return;}
  if(i.isButton()&&i.customId.startsWith("nexus_affiliation_approve:")){const [,id,side="requester"]=i.customId.split(":");await reviewAction(i,id,"approve",side);return;}
  if(i.isButton()&&i.customId.startsWith("nexus_affiliation_reject:")){const [,id,side="requester"]=i.customId.split(":");await reviewAction(i,id,"reject",side);return;}
 }catch(error){console.error("[AFILIACIONES] Error:",error);const p=reply("⚠️ No se pudo completar la acción","Comprueba los permisos del bot y vuelve a intentarlo.","#e05252");if(i.deferred||i.replied)await i.followUp(p).catch(()=>{});else await i.reply(p).catch(()=>{});}
}


export async function runAffiliationsAutomations(client) {
  const pending=(await pool.query(`
    SELECT a.id,a.guild_id,a.server_id,a.requester_id,a.server_name,a.created_at,
      a.requires_partner_approval,a.requester_approved_by,a.partner_approved_by,
      s.review_channel_id,s.embed_config,ps.review_channel_id AS partner_review_channel_id
    FROM affiliations_applications a
    JOIN affiliations_settings s ON s.guild_id=a.guild_id AND s.enabled=TRUE
    LEFT JOIN affiliations_settings ps ON ps.guild_id=a.server_id AND ps.enabled=TRUE
    JOIN guild_settings gs ON gs.guild_id=a.guild_id AND gs.premium_status='premium_permanent'
    WHERE a.status='pending'
      AND s.premium_options @> '{"automations":true}'::jsonb
      AND a.created_at<NOW()-INTERVAL '24 hours'
      AND (a.last_reminder_at IS NULL OR a.last_reminder_at<NOW()-INTERVAL '24 hours')
    ORDER BY a.created_at ASC
    LIMIT 50
  `)).rows;
  let processed=0;
  for(const item of pending){
    try{
      const guild=await client.guilds.fetch(item.guild_id).catch(()=>null);
      const embed=makeEmbed("⏰ Recordatorio de afiliación pendiente",
        "La solicitud **#"+item.id+" · "+item.server_name+"** lleva más de 24 horas pendiente de revisión.",item.embed_config);
      if(!item.requester_approved_by&&guild&&item.review_channel_id){
        const channel=await guild.channels.fetch(item.review_channel_id).catch(()=>null);
        if(channel?.isTextBased()&&!channel.isDMBased())await channel.send({embeds:[embed],allowedMentions:{parse:[]}});
      }
      if(item.requires_partner_approval&&!item.partner_approved_by&&item.server_id&&item.partner_review_channel_id){
        const partnerGuild=await client.guilds.fetch(item.server_id).catch(()=>null);
        const partnerChannel=partnerGuild?await partnerGuild.channels.fetch(item.partner_review_channel_id).catch(()=>null):null;
        if(partnerChannel?.isTextBased()&&!partnerChannel.isDMBased())await partnerChannel.send({embeds:[embed],allowedMentions:{parse:[]}});
      }
      const applicant=await client.users.fetch(item.requester_id).catch(()=>null);
      await applicant?.send({embeds:[makeEmbed("⏰ Tu solicitud sigue pendiente",
        "La solicitud de afiliación **#"+item.id+" · "+item.server_name+"** continúa pendiente de revisión en **"+(guild?.name||"el servidor")+"**.",item.embed_config)]}).catch(()=>{});
      await pool.query("UPDATE affiliations_applications SET last_reminder_at=NOW() WHERE id=$1 AND status='pending'",[item.id]);
      processed++;
    }catch(error){console.error("[AFILIACIONES] Error en recordatorio automático #"+item.id+":",error);}
  }
  if(processed)console.log("[AFILIACIONES] Recordatorios PREMIUM enviados: "+processed+".");
  return {processed};
}

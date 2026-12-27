import { replyEmbed, followUpEmbed, editReplyEmbed, sendEmbed } from "./embed-messages.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits } from "discord.js";
import { pool } from "../database/database.js";
import { createPartnerRenewalTicket } from "./tickets.js";
const color = 0x397de8;
const getConfig = async id => (await pool.query("SELECT * FROM partners_settings WHERE guild_id=$1",[id])).rows[0] || null;
export async function applyPartnersControlConfig(guildId,c,updatedAt) {
 const old=(await pool.query("SELECT control_updated_at FROM partners_settings WHERE guild_id=$1",[guildId])).rows[0];
 if(old?.control_updated_at && new Date(old.control_updated_at)>=new Date(updatedAt)) return false;
 const roles=Array.isArray(c.staff_role_ids)?c.staff_role_ids.filter(x=>/^\d{17,20}$/.test(String(x))):[];
 await pool.query("INSERT INTO partners_settings(guild_id,enabled,request_channel_id,ticket_category_id,partner_category_id,staff_role_ids,mention_everyone,interval_days,control_updated_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,request_channel_id=EXCLUDED.request_channel_id,ticket_category_id=EXCLUDED.ticket_category_id,partner_category_id=EXCLUDED.partner_category_id,staff_role_ids=EXCLUDED.staff_role_ids,mention_everyone=EXCLUDED.mention_everyone,interval_days=EXCLUDED.interval_days,control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()",
 [guildId,!!c.enabled,c.request_channel_id||null,c.ticket_category_id||null,c.partner_category_id||null,JSON.stringify(roles),c.mention_everyone!==false,Math.min(30,Math.max(1,Number(c.interval_days)||7)),updatedAt]);
 return true;
}
const buttons=(id,renew=false)=>[new ActionRowBuilder().addComponents(...(renew?[new ButtonBuilder().setCustomId("nexus_partner_renew:"+id).setLabel("Gestionar renovación por ticket").setStyle(ButtonStyle.Primary)]:[new ButtonBuilder().setCustomId("nexus_partner_approve:"+id).setLabel("Aprobar socio").setStyle(ButtonStyle.Success),new ButtonBuilder().setCustomId("nexus_partner_reject:"+id).setLabel("Rechazar").setStyle(ButtonStyle.Danger)]))];
async function allowed(i,c){if(i.user.id===i.guild.ownerId)return true;const m=await i.guild.members.fetch(i.user.id).catch(()=>null);return !!m&&(m.permissions.has(PermissionFlagsBits.Administrator)||m.permissions.has(PermissionFlagsBits.ManageGuild)||(c.staff_role_ids||[]).some(id=>m.roles.cache.has(id)));}
async function makeTicket(g,c,user,title,body,components=[]){
 const perms=[{id:g.roles.everyone.id,deny:[PermissionFlagsBits.ViewChannel]},{id:user,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]},{id:g.members.me.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.ManageChannels]}];
 for(const id of c.staff_role_ids||[])perms.push({id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]});
 const ch=await g.channels.create({name:"socio-ticket",type:ChannelType.GuildText,parent:c.ticket_category_id||undefined,permissionOverwrites:perms,reason:"Gestión de socios NEXUS"});
 await ch.send({embeds:[new EmbedBuilder().setColor(color).setTitle(title).setDescription(body)],components,allowedMentions:{parse:[]}});return ch;
}
export async function handlePartnerMessage(m){
 if(!m.guild||m.author.bot||m.webhookId||m.system||!/^solicito\s+socio\b/i.test(m.content.trim()))return;const c=await getConfig(m.guildId);
 if(!c?.enabled||m.channelId!==c.request_channel_id||!/^solicito\s+socio\b/i.test(m.content.trim()))return;
 await m.reply({content:"@everyone <@&1569131326018293845>",embeds:[new EmbedBuilder().setColor(color).setTitle("🤝 Solicitud de socio").setDescription("Antes de solicitar ser socio, pasa por <#1569126692872659035> y comprueba que cumples los requisitos. Si los cumples, pulsa el botón y envía la **Plantilla del Servidor** e indica quién es el **Representante** (mención o ID de Discord). El equipo autorizado revisará la solicitud mediante un ticket.")],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("nexus_partner_apply").setLabel("Enviar solicitud de socio").setStyle(ButtonStyle.Primary))],allowedMentions:{parse:["everyone"],roles:["1569131326018293845"],repliedUser:false}});
}
async function submit(i){
 await i.deferReply({ephemeral:true});const name=i.fields.getTextInputValue("name").trim(),template=i.fields.getTextInputValue("template").trim(),rep=i.fields.getTextInputValue("rep").match(/\d{17,20}/)?.[0];
 if(!name||!template||!rep){await editReplyEmbed(i, "Completa el nombre, la plantilla y menciona al representante o pega su ID.");return;}
 const c=await getConfig(i.guildId);if(!c?.enabled){await editReplyEmbed(i, "El módulo Socios no está activado.");return;}
 const dup=await pool.query("SELECT id FROM partner_applications WHERE guild_id=$1 AND requester_id=$2 AND status='pending'",[i.guildId,i.user.id]);if(dup.rowCount){await editReplyEmbed(i, "Ya tienes una solicitud pendiente.");return;}
 const recent=await pool.query("SELECT created_at FROM partner_applications WHERE guild_id=$1 AND created_at>NOW()-INTERVAL '7 days' ORDER BY created_at DESC LIMIT 1",[i.guildId]);
 if(recent.rowCount){const until=Math.floor((new Date(recent.rows[0].created_at).getTime()+7*86400000)/1000);await editReplyEmbed(i,"Este servidor podrá enviar otra solicitud de socio <t:"+until+":R>. El intervalo es de 7 días.");return;}
 const a=(await pool.query("INSERT INTO partner_applications(guild_id,requester_id,server_name,template,representative_user_id,status) VALUES($1,$2,$3,$4,$5,'pending') RETURNING *",[i.guildId,i.user.id,name,template,rep])).rows[0];
 const t=await makeTicket(i.guild,c,i.user.id,"🤝 Solicitud de socio #"+a.id,"**Servidor:** "+name+"\n**Plantilla del Servidor:** "+template+"\n**Representante:** <@"+rep+">",buttons(a.id));
 await pool.query("UPDATE partner_applications SET ticket_channel_id=$2 WHERE id=$1",[a.id,t.id]);await editReplyEmbed(i, "Solicitud enviada. El equipo la gestionará en "+t+".");
}
async function approve(i,id){
 await i.deferReply({ephemeral:true});const c=await getConfig(i.guildId);if(!await allowed(i,c)){await editReplyEmbed(i, "No tienes permisos para aprobar socios.");return;}
 const a=(await pool.query("SELECT * FROM partner_applications WHERE id=$1 AND guild_id=$2 AND status='pending'",[id,i.guildId])).rows[0];if(!a){await editReplyEmbed(i, "La solicitud ya no está pendiente.");return;}
 const slug=a.server_name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,65)||"nuevo";
 const ch=await i.guild.channels.create({name:"🤝・socio-"+slug,type:ChannelType.GuildText,parent:c.partner_category_id||undefined,permissionOverwrites:[{id:i.guild.roles.everyone.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]},{id:i.guild.members.me.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.ManageChannels]}],reason:"Socio aprobado"});
 const p=(await pool.query("INSERT INTO partners(guild_id,application_id,server_name,template,representative_user_id,public_channel_id,next_reminder_at,status) VALUES($1,$2,$3,$4,$5,$6,NOW()+(($7)::text||' days')::interval,'active') RETURNING id",[i.guildId,a.id,a.server_name,a.template,a.representative_user_id,ch.id,7])).rows[0];
 await pool.query("UPDATE partner_applications SET status='approved',approved_by=$2,public_channel_id=$3,updated_at=NOW() WHERE id=$1",[a.id,i.user.id,ch.id]);
 await pool.query("INSERT INTO partner_events(partner_id,actor_id,event_type,details) VALUES($1,$2,'approved',$3::jsonb)",[p.id,i.user.id,JSON.stringify({channelId:ch.id})]);
 const all=true;
 await ch.send({embeds:[new EmbedBuilder().setColor(color).setTitle("🤝 Nuevo servidor socio: "+a.server_name).setDescription((all?"@everyone\n\n":"")+"**Plantilla del Servidor:**\n"+a.template+"\n\n**Representante:** <@"+a.representative_user_id+">").addFields({name:"Renovación",value:"Aviso cada "+(c.interval_days||7)+" días. Gestión mediante ticket."})],allowedMentions:{parse:all?["everyone"]:[],users:[a.representative_user_id]}});
 const user=await i.guild.members.fetch(a.requester_id).catch(()=>null);await sendEmbed(user, "Tu solicitud ha sido aprobada. Canal público: "+ch).catch(()=>{});await editReplyEmbed(i, "Socio aprobado. Canal público creado: "+ch+".");
}
async function reject(i,id){
 await i.deferReply({ephemeral:true});const c=await getConfig(i.guildId);if(!await allowed(i,c)){await editReplyEmbed(i, "No tienes permisos para rechazar socios.");return;}
 const a=(await pool.query("UPDATE partner_applications SET status='rejected',approved_by=$3,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='pending' RETURNING *",[id,i.guildId,i.user.id])).rows[0];if(!a){await editReplyEmbed(i, "La solicitud ya no está pendiente.");return;}
 const u=await i.guild.members.fetch(a.requester_id).catch(()=>null);await sendEmbed(u, "Tu solicitud de socio no ha sido aprobada.").catch(()=>{});await editReplyEmbed(i, "Solicitud rechazada.");
}
async function renewal(i,id){
 await i.deferReply({ephemeral:true});
 const p=(await pool.query("SELECT * FROM partners WHERE id=$1 AND guild_id=$2 AND status='active'",[id,i.guildId])).rows[0];
 if(!p){await editReplyEmbed(i,"Este socio ya no está activo.");return;}
 if(i.user.id!==p.representative_user_id&&i.user.id!==i.guild.ownerId){await editReplyEmbed(i,"Solo el representante o propietario puede solicitar la renovación.");return;}
 await createPartnerRenewalTicket(i,p);
}

export async function handlePartnersInteraction(i){
 try{
  if(i.isButton()&&i.customId==="nexus_partner_apply"){const m=new ModalBuilder().setCustomId("nexus_partner_application").setTitle("Solicitud de socio");m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("name").setLabel("Nombre del servidor").setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true)),new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("template").setLabel("Plantilla del Servidor").setStyle(TextInputStyle.Paragraph).setMaxLength(1500).setRequired(true)),new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("rep").setLabel("Representante (mención o ID Discord)").setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true)));await i.showModal(m);return;}
  if(i.isModalSubmit()&&i.customId==="nexus_partner_application"){await submit(i);return;}if(!i.isButton())return;const [action,id]=i.customId.split(":");if(action==="nexus_partner_approve")await approve(i,id);else if(action==="nexus_partner_reject")await reject(i,id);else if(action==="nexus_partner_renew")await renewal(i,id);
 }catch(e){console.error("[SOCIOS] Error:",e);const p={content:"No se pudo completar la gestión de socios. Revisa los permisos del bot.",ephemeral:true};if(i.deferred||i.replied)await followUpEmbed(i, p).catch(()=>{});else await replyEmbed(i, p).catch(()=>{});}
}
export async function processPartnerRenewals(client){
 const due=await pool.query("SELECT * FROM partners WHERE status='active' AND next_reminder_at<=NOW() ORDER BY next_reminder_at LIMIT 50");
 for(const p of due.rows){const c=await getConfig(p.guild_id),g=await client.guilds.fetch(p.guild_id).catch(()=>null),ch=g?await g.channels.fetch(p.public_channel_id).catch(()=>null):null,all=c?.mention_everyone!==false;
  if(ch?.isTextBased())await ch.send({embeds:[new EmbedBuilder().setColor(color).setTitle("🔄 Renovación semanal · "+p.server_name).setDescription((all?"@everyone\n\n":"")+"Recordatorio de renovación. El representante puede abrir un ticket para gestionarla.")],components:buttons(p.id,true),allowedMentions:{parse:all?["everyone"]:[],users:[p.representative_user_id]}}).catch(console.error);
  const rep=await client.users.fetch(p.representative_user_id).catch(()=>null);await sendEmbed(rep, "Recordatorio de renovación de socio: "+p.server_name+". Gestiona la renovación mediante el botón del canal público.").catch(()=>{});
  await pool.query("UPDATE partners SET next_reminder_at=NOW()+(($2)::text||' days')::interval,last_reminder_at=NOW(),updated_at=NOW() WHERE id=$1 AND next_reminder_at<=NOW()",[p.id,c?.interval_days||7]);
  await pool.query("INSERT INTO partner_events(partner_id,event_type,details) VALUES($1,'reminder_sent',$2::jsonb)",[p.id,JSON.stringify({publicPosted:!!ch?.isTextBased(),dmAttempted:true})]);
 }
}

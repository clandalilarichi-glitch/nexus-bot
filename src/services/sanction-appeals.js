import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder,
  PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} from "discord.js";
import { pool } from "../database/database.js";

const TYPES = ["warn", "kick", "timeout", "tempban", "ban"];
const LABELS = { warn:"Advertencia (WARN)", kick:"Expulsión (KICK)", timeout:"Suspensión temporal (TIMEOUT)", tempban:"Baneo temporal (TEMPBAN)", ban:"Baneo permanente (BAN)" };

function colorOf(value) { return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? Number.parseInt(value.slice(1),16) : 0x5865f2; }
function makeEmbed(config, fallback) {
  const embed = new EmbedBuilder().setColor(colorOf(config.color)).setTitle(String(config.title || fallback).slice(0,256));
  if (config.description) embed.setDescription(String(config.description).slice(0,4000));
  if (config.image_url && /^https:\/\//i.test(config.image_url)) embed.setImage(config.image_url);
  if (config.footer) embed.setFooter({ text:String(config.footer).slice(0,2048) });
  return embed;
}

async function publishOne(guild, kind, config, appealButton=false) {
  const channelId=String(config?.channel_id || "");
  const requestAt=String(config?.publish_requested_at || "");
  if (!requestAt || !/^\d{17,20}$/.test(channelId) || (!config?.title?.trim() && !config?.description?.trim())) return;
  const channel=await guild.channels.fetch(channelId).catch(()=>null);
  const me=guild.members.me;
  if (!channel?.isTextBased() || !channel.send || !me || !channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages) || !channel.permissionsFor(me)?.has(PermissionFlagsBits.EmbedLinks)) return;
  const normalized={title:config.title||"",description:config.description||"",color:config.color||"#5865f2",image_url:config.image_url||"",footer:config.footer||"",channel_id:channelId};
  const hash=Buffer.from(JSON.stringify(normalized)).toString("base64url").slice(0,64);
  const found=await pool.query("SELECT message_id,channel_id,content_hash,publish_requested_at FROM moderation_embed_publications WHERE guild_id=$1 AND embed_key=$2",[guild.id,kind]);
  if(found.rows[0]?.publish_requested_at===requestAt) return;
  const embed=makeEmbed(normalized,kind==="sanction_rules"?"Normas de sanción":"Apelaciones");
  const components=appealButton?[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("nexus:appeal:open").setLabel("Apelar sanción").setStyle(ButtonStyle.Primary))]:[];
  let message=null;
  if(found.rows[0]?.message_id && found.rows[0]?.channel_id===channelId) {
    const oldChannel=await guild.channels.fetch(channelId).catch(()=>null);
    const oldMessage=oldChannel?.messages?.fetch?await oldChannel.messages.fetch(found.rows[0].message_id).catch(()=>null):null;
    if(oldMessage) message=await oldMessage.edit({embeds:[embed],components}).catch(()=>null);
  }
  if(!message) message=await channel.send({embeds:[embed],components,allowedMentions:{parse:[]}});
  await pool.query("INSERT INTO moderation_embed_publications (guild_id,embed_key,channel_id,message_id,content_hash,publish_requested_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,NOW()) ON CONFLICT (guild_id,embed_key) DO UPDATE SET channel_id=EXCLUDED.channel_id,message_id=EXCLUDED.message_id,content_hash=EXCLUDED.content_hash,publish_requested_at=EXCLUDED.publish_requested_at,updated_at=NOW()",[guild.id,kind,channelId,message.id,hash,requestAt]);
}

export async function syncModerationEmbeds(client,guildId,config) {
  const guild=client?.guilds?.cache?.get(guildId);
  if(!guild||!config)return;
  try {
    await pool.query("INSERT INTO moderation_server_config (guild_id,config,updated_at) VALUES ($1,$2::jsonb,NOW()) ON CONFLICT (guild_id) DO UPDATE SET config=EXCLUDED.config,updated_at=NOW() WHERE moderation_server_config.config IS DISTINCT FROM EXCLUDED.config",[guildId,JSON.stringify(config)]);
    await publishOne(guild,"sanction_rules",config.sanction_rules_embed,false);
    if(config.appeals?.enabled===true) await publishOne(guild,"appeals",config.appeal_embed,true);
  } catch(error) { console.error("[MODERACIÓN] No se pudieron publicar los embeds configurados:",error); }
}

function isStaff(interaction,config) {
  if(interaction.user.id===interaction.guild?.ownerId || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) || interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) return true;
  const allowedRoles=Array.isArray(config?.moderator_role_ids)?config.moderator_role_ids:[];
  const memberRoles=interaction.member?.roles;
  if(memberRoles?.cache?.some(role=>allowedRoles.includes(role.id))) return true;
  return Array.isArray(memberRoles) && memberRoles.some(roleId=>allowedRoles.includes(roleId));
}

async function openAppealModal(interaction,guildId,type) {
  const modal=new ModalBuilder().setCustomId("nexus:appeal:submit:"+guildId+":"+type).setTitle("Apelar "+LABELS[type].slice(0,35));
  const sanctionId=new TextInputBuilder().setCustomId("sanction_id").setLabel("ID de la sanción (aparece en su registro)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20);
  const reason=new TextInputBuilder().setCustomId("reason").setLabel("Explica por qué quieres apelar").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1500);
  const evidence=new TextInputBuilder().setCustomId("evidence").setLabel("Enlace a pruebas (opcional)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500);
  modal.addComponents(new ActionRowBuilder().addComponents(sanctionId),new ActionRowBuilder().addComponents(reason),new ActionRowBuilder().addComponents(evidence));
  await interaction.showModal(modal);
}

async function submitAppeal(interaction,guildId,type) {
  const guild=interaction.guild || interaction.client.guilds.cache.get(guildId);
  if(!guild) { await interaction.reply({content:"No se puede localizar el servidor de esa sanción.",ephemeral:true}); return; }
  const cfg=await pool.query("SELECT config FROM moderation_server_config WHERE guild_id=$1 LIMIT 1",[guildId]).catch(()=>({rows:[]}));
  const config=cfg.rows[0]?.config||{};
  if(config.appeals?.enabled!==true || config.appeals?.appealable?.[type]!==true) { await interaction.reply({content:"Este tipo de sanción no admite apelaciones en este servidor.",ephemeral:true}); return; }
  const sanctionId=interaction.fields.getTextInputValue("sanction_id").trim();
  if(!/^\d{1,20}$/.test(sanctionId)) { await interaction.reply({content:"El ID de la sanción no es válido.",ephemeral:true}); return; }
  const sanction=type==="tempban"
    ? await pool.query("SELECT ma.id,ma.action,ma.target_id,ma.reason FROM moderation_actions ma JOIN moderation_temporary_bans tb ON tb.guild_id=ma.guild_id AND tb.user_id=ma.target_id AND tb.status='active' WHERE ma.guild_id=$1 AND ma.id=$2 AND ma.target_id=$3 AND ma.action='ban' LIMIT 1",[guildId,sanctionId,interaction.user.id])
    : await pool.query("SELECT ma.id,ma.action,ma.target_id,ma.reason FROM moderation_actions ma WHERE ma.guild_id=$1 AND ma.id=$2 AND ma.target_id=$3 AND ma.action=$4 AND NOT EXISTS (SELECT 1 FROM moderation_temporary_bans tb WHERE tb.guild_id=ma.guild_id AND tb.user_id=ma.target_id AND tb.status='active') LIMIT 1",[guildId,sanctionId,interaction.user.id,type]);
  if(!sanction.rows[0]) { await interaction.reply({content:"No encuentro una sanción de ese tipo asociada a tu cuenta en este servidor.",ephemeral:true}); return; }
  const reviewChannelId=config.appeals.review_channel_id;
  if(!/^\d{17,20}$/.test(String(reviewChannelId||""))) { await interaction.reply({content:"El equipo todavía no ha configurado el canal privado de apelaciones.",ephemeral:true}); return; }
  const reason=interaction.fields.getTextInputValue("reason").trim();
  const evidence=interaction.fields.getTextInputValue("evidence").trim();
  let createdAppealId=null;
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[guildId+":"+sanctionId+":"+interaction.user.id]);
    if(config.appeals.prevent_duplicate!==false) {
      const duplicate=await db.query("SELECT id FROM moderation_appeals WHERE guild_id=$1 AND sanction_id=$2 AND user_id=$3 LIMIT 1",[guildId,sanctionId,interaction.user.id]);
      if(duplicate.rows[0]) { await db.query("ROLLBACK"); await interaction.reply({content:"Ya existe una apelación registrada para esa sanción.",ephemeral:true}); return; }
    }
    const inserted=await db.query("INSERT INTO moderation_appeals (guild_id,sanction_id,user_id,user_tag,sanction_type,reason,evidence,status) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING id",[guildId,sanctionId,interaction.user.id,interaction.user.tag,type,reason,evidence||null]);
    const appealId=inserted.rows[0].id;
    createdAppealId=appealId;
    await db.query("UPDATE moderation_actions SET appeal_status='pending' WHERE guild_id=$1 AND id=$2",[guildId,sanctionId]);
    await db.query("COMMIT");
    const channel=await guild.channels.fetch(reviewChannelId).catch(()=>null);
    if(!channel?.isTextBased()||!channel.send) { await pool.query("DELETE FROM moderation_appeals WHERE id=$1",[appealId]); await interaction.reply({content:"No se puede acceder al canal privado de apelaciones. Avisa al equipo.",ephemeral:true}); return; }
    const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("NEXUS BOT · Nueva apelación #"+appealId).addFields(
      {name:"Miembro",value:interaction.user.tag+" ("+interaction.user.id+")",inline:false},
      {name:"Sanción",value:"#"+sanctionId+" · "+LABELS[type],inline:true},
      {name:"Motivo original",value:String(sanction.rows[0].reason||"—").slice(0,1024),inline:false},
      {name:"Explicación",value:reason.slice(0,1024),inline:false},
      {name:"Pruebas",value:evidence||"No adjuntadas",inline:false}
    ).setTimestamp();
    const row=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("nexus:appeal:decision:"+appealId+":accept").setLabel("Aceptar").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("nexus:appeal:decision:"+appealId+":reject").setLabel("Rechazar").setStyle(ButtonStyle.Danger)
    );
    await channel.send({embeds:[embed],components:[row],allowedMentions:{parse:[]}});
    await interaction.reply({content:"Tu apelación #"+appealId+" se ha enviado al equipo de moderación.",ephemeral:true});
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    if(createdAppealId!==null) { await pool.query("DELETE FROM moderation_appeals WHERE id=$1 AND status='pending'",[createdAppealId]).catch(()=>{}); await pool.query("UPDATE moderation_actions SET appeal_status='none' WHERE guild_id=$1 AND id=$2 AND appeal_status='pending'",[guildId,sanctionId]).catch(()=>{}); }
    if(error?.code==="23505") { await interaction.reply({content:"Ya existe una apelación registrada para esa sanción.",ephemeral:true}); return; }
    console.error("[APELACIONES] No se pudo registrar la apelación:",error);
    await interaction.reply({content:"No se pudo enviar la apelación. Inténtalo más tarde.",ephemeral:true}).catch(()=>{});
  } finally { db.release(); }
}

async function decideAppeal(interaction,appealId,decision) {
  const settings=await pool.query("SELECT config FROM moderation_server_config WHERE guild_id=$1 LIMIT 1",[interaction.guildId]).catch(()=>({rows:[]}));
  const config=settings.rows[0]?.config||{};
  if(!isStaff(interaction,config)) { await interaction.reply({content:"No tienes permisos para resolver apelaciones.",ephemeral:true}); return; }
  const status=decision==="accept"?"accepted":"rejected";
  const pending=await pool.query(
    "SELECT a.user_id,a.sanction_id,a.sanction_type,m.action,m.target_id FROM moderation_appeals a JOIN moderation_actions m ON m.guild_id=a.guild_id AND m.id=a.sanction_id WHERE a.id=$1 AND a.guild_id=$2 AND a.status='pending' LIMIT 1",
    [appealId,interaction.guildId]
  );
  const appeal=pending.rows[0];
  if(!appeal) { await interaction.reply({content:"Esta apelación ya fue resuelta o no existe.",ephemeral:true}); return; }
  if(status==="accepted") {
    const targetId=appeal.user_id;
    const reason="NEXUS BOT: sanción retirada tras aceptar la apelación #"+appealId+".";
    if(appeal.sanction_type==="timeout") {
      const member=await interaction.guild.members.fetch(targetId).catch(()=>null);
      if(member?.communicationDisabledUntilTimestamp) await member.timeout(null,reason);
    } else if(appeal.sanction_type==="ban" || appeal.sanction_type==="tempban") {
      try {
        await interaction.guild.members.unban(targetId,reason);
      } catch(error) {
        if(error?.code!==10026 && error?.code!==10013) throw error;
      }
      if(appeal.sanction_type==="tempban") {
        await pool.query("UPDATE moderation_temporary_bans SET status='cancelled',unbanned_at=NOW() WHERE guild_id=$1 AND user_id=$2 AND status='active'",[interaction.guildId,targetId]);
      }
    }
  }
  const result=await pool.query(
    "UPDATE moderation_appeals SET status=$2,reviewer_id=$3,reviewer_tag=$4,reviewed_at=NOW() WHERE id=$1 AND guild_id=$5 AND status='pending' RETURNING user_id,sanction_id",
    [appealId,status,interaction.user.id,interaction.user.tag,interaction.guildId]
  );
  if(!result.rows[0]) { await interaction.reply({content:"Esta apelación ya fue resuelta o no existe.",ephemeral:true}); return; }
  await pool.query("UPDATE moderation_actions SET appeal_status=$2 WHERE guild_id=$1 AND id=$3",[interaction.guildId,status,result.rows[0].sanction_id]);
  const applicant=await interaction.client.users.fetch(result.rows[0].user_id).catch(()=>null);
  if(applicant) await applicant.send("Tu apelación #"+appealId+" en **"+interaction.guild.name+"** ha sido "+(status==="accepted"?"aceptada":"rechazada")+(status==="accepted"?". La sanción ha sido retirada o anulada.":".")).catch(()=>{});
  const disabledRows=interaction.message.components.map(row=>new ActionRowBuilder().addComponents(row.components.map(component=>ButtonBuilder.from(component).setDisabled(true))));
  await interaction.update({components:disabledRows});
  await interaction.followUp({content:"Apelación #"+appealId+" marcada como "+status+".",ephemeral:true});
}

export async function buildSanctionAppealComponents(guildId,type) {
  if(!TYPES.includes(type)) return [];
  const result=await pool.query("SELECT config FROM moderation_server_config WHERE guild_id=$1 LIMIT 1",[guildId]).catch(()=>({rows:[]}));
  const config=result.rows[0]?.config || {};
  if(config.appeals?.enabled!==true || config.appeals?.appealable?.[type]!==true) return [];
  return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("nexus:appeal:open:"+guildId+":"+type).setLabel("Apelar esta sanción").setStyle(ButtonStyle.Primary))];
}

export async function handleSanctionAppealsInteraction(interaction) {
  if(interaction.isButton()&&(interaction.customId==="nexus:appeal:open" || interaction.customId.startsWith("nexus:appeal:open:"))) {
    const parts=interaction.customId.split(":");
    const guildId=parts[3] || interaction.guildId;
    const forcedType=parts[4] || "";
    const result=await pool.query("SELECT config FROM moderation_server_config WHERE guild_id=$1 LIMIT 1",[guildId]).catch(()=>({rows:[]}));
    const config=result.rows[0]?.config||{};
    const types=TYPES.filter(type=>config.appeals?.appealable?.[type]===true);
    if(config.appeals?.enabled===true && forcedType && TYPES.includes(forcedType) && types.includes(forcedType)) { await openAppealModal(interaction,guildId,forcedType); return; }
    if(config.appeals?.enabled!==true||!types.length) { await interaction.reply({content:"No hay tipos de sanción apelables configurados.",ephemeral:true}); return; }
    const menu=new StringSelectMenuBuilder().setCustomId("nexus:appeal:type").setPlaceholder("Selecciona la sanción que quieres apelar").addOptions(types.map(type=>({label:LABELS[type],value:type})));
    await interaction.reply({content:"Selecciona el tipo de sanción:",components:[new ActionRowBuilder().addComponents(menu)],ephemeral:true});
    return;
  }
  if(interaction.isStringSelectMenu()&&interaction.customId==="nexus:appeal:type") {
    const type=interaction.values[0]; if(!TYPES.includes(type))return;
    await openAppealModal(interaction,interaction.guildId,type); return;
  }
  if(interaction.isModalSubmit()&&interaction.customId.startsWith("nexus:appeal:submit:")) {
    const parts=interaction.customId.split(":");
    await submitAppeal(interaction,parts[3] || interaction.guildId,parts[4] || ""); return;
  }
  if(interaction.isButton()&&interaction.customId.startsWith("nexus:appeal:decision:")) {
    const parts=interaction.customId.split(":"); const appealId=parts[3], decision=parts[4];
    if(!/^\d+$/.test(appealId||"")||!["accept","reject"].includes(decision))return;
    await decideAppeal(interaction,appealId,decision);
  }
}

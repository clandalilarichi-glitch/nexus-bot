import { replyEmbed, followUpEmbed, editReplyEmbed, sendEmbed } from "./embed-messages.js";
import { EmbedBuilder, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordRpgMissionProgress } from "./economy.js";

const DEFAULT_START = "¡Gracias {user} por impulsar {server}! Ahora tenemos {boost_count} boosts.";
const DEFAULT_END = "Gracias por haber impulsado {server}, {user}. ¡Esperamos verte pronto de nuevo!";

export const boostersCommandDefinitions = [
  new SlashCommandBuilder().setName("boosters").setDescription("Consulta los impulsos y beneficios del servidor.")
    .addSubcommand(s=>s.setName("estado").setDescription("Consulta el estado de los boosts del servidor."))
    .addSubcommand(s=>s.setName("top").setDescription("Muestra el ranking de boosters."))
    .addSubcommand(s=>s.setName("beneficios").setDescription("Consulta las recompensas disponibles para boosters."))
    .toJSON()
];

async function getConfig(guildId) {
  const result=await pool.query("SELECT * FROM booster_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]||null;
}
async function hasPermanentPremium(guildId) {
  const result=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]?.premium_status==="premium_permanent";
}
function renderMessage(template,member,boostCount) {
  return String(template||"")
    .replaceAll("{user}",`<@${member.id}>`)
    .replaceAll("{server}",member.guild.name)
    .replaceAll("{boost_count}",String(boostCount??member.guild.premiumSubscriptionCount??0))
    .slice(0,4000);
}
async function publish(client,channelId,title,description,userId) {
  if(!channelId)return;
  const channel=await client.channels.fetch(channelId).catch(()=>null);
  if(!channel?.isTextBased?.()||!channel.send)return;
  const message=await channel.send({
    embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle(title).setDescription(description).setTimestamp()],
    allowedMentions:{parse:[],users:userId?[userId]:[],roles:[]}
  }).catch(error=>{console.warn("[BOOSTERS] No se pudo publicar el anuncio:",error.message);return null;});
  if(message) await message.react("💎").catch(()=>{});
}


async function syncBoosterRole(member,roleId,add) {
  if(!roleId)return {skipped:true,reason:"role_not_configured"};
  const guild=member.guild;
  const botMember=guild.members.me??await guild.members.fetchMe().catch(()=>null);
  const role=await guild.roles.fetch(roleId).catch(()=>null);
  if(!botMember?.permissions.has("ManageRoles")||!role||role.managed||role.id===guild.id||botMember.roles.highest.comparePositionTo(role)<=0) {
    console.warn("[BOOSTERS] No se pudo sincronizar el rol exclusivo; comprueba Gestionar roles y la jerarquía.");
    return {success:false,reason:"role_unavailable"};
  }
  try {
    if(add&&!member.roles.cache.has(roleId)) await member.roles.add(role,"NEXUS BOT · boost activo");
    if(!add&&member.roles.cache.has(roleId)) await member.roles.remove(role,"NEXUS BOT · boost finalizado");
    return {success:true};
  } catch(error) {
    console.warn("[BOOSTERS] Error sincronizando el rol exclusivo:",error.message);
    return {success:false,reason:"discord_api_error"};
  }
}

async function startBoost(member,config) {
  const boostStartedAt=new Date(member.premiumSince);
  const premium=await hasPermanentPremium(member.guild.id);
  const rewardsEnabled=premium&&config.premium_rewards_enabled===true;
  const coins=rewardsEnabled?Number(config.reward_coins||0):0;
  const xp=rewardsEnabled?Number(config.reward_xp||0):0;
  const db=await pool.connect();
  let granted=false;
  try {
    await db.query("BEGIN");
    const event=await db.query(
      `INSERT INTO booster_events(guild_id,user_id,event_type,boost_started_at)
       VALUES($1,$2,'started',$3) ON CONFLICT DO NOTHING RETURNING id`,
      [member.guild.id,member.id,boostStartedAt]
    );
    if(!event.rowCount){await db.query("ROLLBACK");return {duplicate:true,coins:0,xp:0};}
    await db.query(
      `INSERT INTO booster_members(guild_id,user_id,active,boost_started_at,first_boosted_at,last_boosted_at,total_boosts,updated_at)
       VALUES($1,$2,TRUE,$3,$3,NOW(),1,NOW())
       ON CONFLICT(guild_id,user_id) DO UPDATE SET active=TRUE,boost_started_at=EXCLUDED.boost_started_at,
       first_boosted_at=COALESCE(booster_members.first_boosted_at,EXCLUDED.first_boosted_at),
       last_boosted_at=NOW(),total_boosts=booster_members.total_boosts+1,updated_at=NOW()`,
      [member.guild.id,member.id,boostStartedAt]
    );
    if(coins>0||xp>0){
      await db.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[member.id]);
      await db.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[member.id]);
      const wallet=await db.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[member.id]);
      const balance=Number(wallet.rows[0]?.balance||0);
      if(coins>0){
        const next=balance+coins;
        const idempotencyKey=`booster:${member.guild.id}:${member.id}:${boostStartedAt.toISOString()}`;
        await db.query(
          `UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1`,
          [member.id,next,coins]
        );
        await db.query(
          `INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata)
           VALUES($1,$2,$3,'booster_reward',$4,$5,$6::jsonb) ON CONFLICT DO NOTHING`,
          [member.id,coins,next,member.guild.id,idempotencyKey,JSON.stringify({boost_started_at:boostStartedAt.toISOString()})]
        );
      }
      if(xp>0) await db.query(
        "UPDATE economy_profiles SET xp=xp+$2,level=GREATEST(1,FLOOR(SQRT((xp+$2)::numeric/100)::numeric)::integer+1),updated_at=NOW() WHERE user_id=$1",
        [member.id,xp]
      );
      await db.query("UPDATE booster_events SET coins_awarded=$4,xp_awarded=$5 WHERE id=$1 AND guild_id=$2 AND user_id=$3",
        [event.rows[0].id,member.guild.id,member.id,coins,xp]);
      granted=true;
    }
    await db.query("COMMIT");
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {db.release();}
  return {duplicate:false,coins,xp,granted};
}

async function endBoost(member,config,oldMember) {
  const boostStartedAt=new Date(oldMember.premiumSince||Date.now());
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const event=await db.query(
      `INSERT INTO booster_events(guild_id,user_id,event_type,boost_started_at)
       VALUES($1,$2,'ended',$3) ON CONFLICT DO NOTHING RETURNING id`,
      [member.guild.id,member.id,boostStartedAt]
    );
    if(!event.rowCount){await db.query("ROLLBACK");return;}
    await db.query("UPDATE booster_members SET active=FALSE,updated_at=NOW() WHERE guild_id=$1 AND user_id=$2",[member.guild.id,member.id]);
    await db.query("COMMIT");
  } catch(error){await db.query("ROLLBACK").catch(()=>{});throw error;}
  finally{db.release();}
}

export async function handleBoosterMemberUpdate(oldMember,newMember,client) {
  if(!newMember.guild||newMember.user?.bot)return;
  const oldStart=oldMember.premiumSince?new Date(oldMember.premiumSince).getTime():null;
  const newStart=newMember.premiumSince?new Date(newMember.premiumSince).getTime():null;
  if(oldStart===newStart)return;
  const config=await getConfig(newMember.guild.id);
  if(!config)return;
  if(newStart!==null){
    if(!config.enabled)return;
    const reward=await startBoost(newMember,config);
    if(reward.duplicate)return;
    await syncBoosterRole(newMember,config.booster_role_id,true);
    await recordRpgMissionProgress({guildId:newMember.guild.id,userId:newMember.id,type:"boost"}).catch(error=>console.warn("[BOOSTERS] No se pudo actualizar el progreso de logros:",error.message));
    const count=newMember.guild.premiumSubscriptionCount??0;
    await publish(client,config.announcement_channel_id,"💎 ¡Nuevo booster!",renderMessage(config.boost_start_message||DEFAULT_START,newMember,count),newMember.id);
    if(reward.granted&&config.benefits_channel_id){
      const parts=[];
      if(reward.coins)parts.push(`**+${reward.coins.toLocaleString("es-ES")} monedas**`);
      if(reward.xp)parts.push(`**+${reward.xp.toLocaleString("es-ES")} XP**`);
      await publish(client,config.benefits_channel_id,"🎁 Recompensa de booster","Gracias por apoyar el servidor. Has recibido "+parts.join(" y ")+".",newMember.id);
    }
    return;
  }
  await syncBoosterRole(newMember,config?.booster_role_id,false);
  await endBoost(newMember,config,oldMember);
  await publish(client,config.announcement_channel_id,"💙 Gracias por tu apoyo",renderMessage(config.boost_end_message||DEFAULT_END,newMember,newMember.guild.premiumSubscriptionCount??0),newMember.id);
}

export async function handleBoosterMemberRemove(member,client) {
  if(!member.guild||member.user?.bot||!member.premiumSince)return;
  const config=await getConfig(member.guild.id);
  if(!config)return;
  await endBoost(member,config,member);
  await publish(client,config.announcement_channel_id,"💙 Gracias por tu apoyo",renderMessage(config.boost_end_message||DEFAULT_END,member,member.guild.premiumSubscriptionCount??0),member.id);
}

export async function handleBoostersInteraction(interaction) {
  if(!interaction.isChatInputCommand()||interaction.commandName!=="boosters")return;
  if(!interaction.inGuild()){await replyEmbed(interaction, {content:"Este comando solo se puede utilizar dentro de un servidor.",ephemeral:true});return;}
  const config=await getConfig(interaction.guildId);
  const sub=interaction.options.getSubcommand();
  if(sub==="estado"){
    const active=await pool.query("SELECT COUNT(*)::int AS count FROM booster_members WHERE guild_id=$1 AND active=TRUE",[interaction.guildId]);
    const total=interaction.guild.premiumSubscriptionCount??0;
    await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("💎 Estado de Boosters")
      .setDescription(`**Boosts actuales de Discord:** ${total}\n**Boosters registrados por NEXUS:** ${active.rows[0]?.count??0}\n**Módulo:** ${config?.enabled?"Activo":"Desactivado"}`)] ,ephemeral:true});
    return;
  }
  if(sub==="top"){
    const result=await pool.query("SELECT user_id,total_boosts,active FROM booster_members WHERE guild_id=$1 ORDER BY total_boosts DESC,last_boosted_at DESC LIMIT 10",[interaction.guildId]);
    const lines=result.rows.map((row,index)=>`${index+1}. <@${row.user_id}> — ${row.total_boosts} boosts ${row.active?"💎":" "}`);
    await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🏆 Top Boosters")
      .setDescription(lines.join("\n")||"Todavía no hay boosters registrados.")],allowedMentions:{parse:[],users:[],roles:[]},ephemeral:false});
    return;
  }
  if(sub==="beneficios"){
    const premium=await hasPermanentPremium(interaction.guildId);
    const enabled=premium&&config?.enabled&&config?.premium_rewards_enabled;
    const details=enabled
      ? `**Monedas por nuevo boost:** ${Number(config.reward_coins||0).toLocaleString("es-ES")}\n**XP por nuevo boost:** ${Number(config.reward_xp||0).toLocaleString("es-ES")}`
      : "Este servidor no tiene recompensas automáticas de Boosters activadas.";
    await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🎁 Beneficios de Boosters").setDescription(details)],ephemeral:true});
  }
}

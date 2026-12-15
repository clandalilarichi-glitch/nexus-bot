import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { applyGlobalEconomyTransaction, getGlobalEconomyWallet } from "../database/economy-rpg.js";
import { recordWeeklyMissionProgress } from "./economy.js";

export const economyRpgProfessionCommandDefinitions = [
  new SlashCommandBuilder().setName("professions").setDescription("Consulta el catálogo de profesiones RPG disponibles.").toJSON(),
  new SlashCommandBuilder().setName("profession").setDescription("Elige una profesión o consulta tu progreso.")
    .addSubcommand(s=>s.setName("join").setDescription("Empieza una profesión RPG.").addStringOption(o=>o.setName("profesion").setDescription("Profesión que quieres aprender.").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s=>s.setName("status").setDescription("Consulta tus profesiones, niveles y rachas.")).toJSON(),
  new SlashCommandBuilder().setName("shift").setDescription("Inicia o completa un turno de profesión.")
    .addSubcommand(s=>s.setName("start").setDescription("Inicia un turno profesional.").addStringOption(o=>o.setName("profesion").setDescription("Profesión en la que quieres trabajar.").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s=>s.setName("complete").setDescription("Completa el turno cuando haya terminado su duración.").addStringOption(o=>o.setName("profesion").setDescription("Profesión del turno que vas a completar.").setRequired(true).setAutocomplete(true))).toJSON()
];

async function autocompleteProfessions(interaction) {
  const focused=String(interaction.options.getFocused()||"").trim();
  const sub=interaction.commandName==="profession"?interaction.options.getSubcommand(false):"";
  const userId=interaction.user.id;
  try {
    const result=await pool.query(
      `SELECT p.profession_key,p.name,p.metadata,up.profession_level
       FROM economy_professions p
       LEFT JOIN economy_user_professions up ON up.profession_key=p.profession_key AND up.user_id=$1
       WHERE p.active=TRUE AND ($2='' OR p.name ILIKE $3 OR p.profession_key ILIKE $3)
         AND ($4<>'shift' OR up.user_id IS NOT NULL)
       ORDER BY p.name LIMIT 25`,
      [userId,focused,"%"+focused+"%",interaction.commandName==="shift"?"shift":sub]
    );
    await interaction.respond(result.rows.map(p=>({name:(String(p.metadata?.emoji||"💼")+" "+p.name+(p.profession_level?" · Nivel "+p.profession_level:"")).slice(0,100),value:p.profession_key})));
  } catch(error) {
    console.error("[PROFESIONES RPG] Error en autocomplete:",error);
    await interaction.respond([]);
  }
}

async function listProfessions(interaction) {
  const result=await pool.query("SELECT profession_key,name,description,max_level,metadata FROM economy_professions WHERE active=TRUE ORDER BY (metadata->>'required_level')::integer NULLS FIRST,name");
  if(!result.rowCount){await interaction.reply({content:"Todavía no hay profesiones disponibles.",ephemeral:true});return;}
  const lines=result.rows.map(p=>{
    const m=p.metadata||{};
    return (m.emoji||"💼")+" **"+p.name+"** · Requiere nivel "+Number(m.required_level||1)+" · Pago "+Number(m.base_reward||0).toLocaleString("es-ES")+" 🪙 · "+Number(m.xp_per_shift||0)+" XP\n"+(p.description||"");
  });
  const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("💼 Profesiones RPG").setDescription(lines.join("\n\n").slice(0,4000)).setFooter({text:"Usa /profession join para empezar y /shift para completar turnos."});
  await interaction.reply({embeds:[embed],ephemeral:true});
}

async function joinProfession(interaction) {
  const key=interaction.options.getString("profesion",true);
  const profile=await pool.query("SELECT level FROM economy_profiles WHERE user_id=$1",[interaction.user.id]);
  const level=Number(profile.rows[0]?.level||1);
  const result=await pool.query("SELECT profession_key,name,metadata FROM economy_professions WHERE profession_key=$1 AND active=TRUE",[key]);
  const profession=result.rows[0];
  if(!profession){await interaction.reply({content:"Esa profesión no está disponible. Consulta /professions.",ephemeral:true});return;}
  const required=Number(profession.metadata?.required_level||1);
  if(level<required){await interaction.reply({content:"Necesitas nivel global **"+required+"** para acceder a "+profession.name+".",ephemeral:true});return;}
  await pool.query(
    "INSERT INTO economy_user_professions(user_id,profession_key) VALUES($1,$2) ON CONFLICT(user_id,profession_key) DO NOTHING",
    [interaction.user.id,key]
  );
  await interaction.reply({content:"¡Ya formas parte de **"+profession.name+"**! Usa /shift profesion:"+key+" para completar tu primer turno.",ephemeral:true});
}

async function professionStatus(interaction) {
  const result=await pool.query(
    `SELECT p.name,p.max_level,p.metadata,up.profession_level,up.xp,up.last_worked_at,up.metadata AS progress
     FROM economy_user_professions up JOIN economy_professions p USING(profession_key)
     WHERE up.user_id=$1 AND p.active=TRUE ORDER BY p.name`,
    [interaction.user.id]
  );
  if(!result.rowCount){await interaction.reply({content:"Aún no tienes profesiones. Consulta /professions y elige una con /profession join.",ephemeral:true});return;}
  const lines=result.rows.map(row=>{
    const streak=Number(row.progress?.streak_count||0);
    const next=Number(row.metadata?.promotion_every_levels||5);
    return (row.metadata?.emoji||"💼")+" **"+row.name+"** · Nivel "+row.profession_level+"/"+row.metadata?.max_level+" · "+Number(row.xp).toLocaleString("es-ES")+" XP · Racha "+streak+" · Próximo ascenso cada "+next+" niveles";
  });
  await interaction.reply({content:"**Tus profesiones**\n"+lines.join("\n"),ephemeral:true});
}

function madridDay(date=new Date()) {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Madrid",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
  const values=Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return values.year+"-"+values.month+"-"+values.day;
}

async function workShift(interaction) {
  const action=interaction.options.getSubcommand();
  const key=interaction.options.getString("profesion",true);
  const config=await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[interaction.guildId]);
  const rpg=config.rows[0]?.settings?.rpg||{enabled:true,activities:{}};
  if(rpg.enabled===false||rpg.activities?.professions?.enabled===false){await interaction.reply({content:"Las profesiones RPG están desactivadas en este servidor.",ephemeral:true});return;}
  await getGlobalEconomyWallet(interaction.user.id);
  const client=await pool.connect();
  let outcome;
  try {
    await client.query("BEGIN");
    const result=await client.query(
      `SELECT p.name,p.active,p.max_level,p.metadata,up.profession_level,up.xp,up.last_worked_at,up.shift_started_at,up.metadata AS progress
       FROM economy_professions p JOIN economy_user_professions up USING(profession_key)
       WHERE p.profession_key=$1 AND up.user_id=$2 FOR UPDATE OF up`,
      [key,interaction.user.id]
    );
    const row=result.rows[0];
    if(!row||!row.active){await client.query("ROLLBACK");await interaction.reply({content:"No perteneces a esa profesión. Usa /profession join para apuntarte.",ephemeral:true});return;}
    const m=row.metadata||{};
    const duration=Math.max(1,Number(m.shift_duration_minutes||10));
    const cooldown=Number(m.cooldown_seconds||1800);
    const now=new Date();
    if(action==="start"){
      if(row.shift_started_at){
        const finish=new Date(new Date(row.shift_started_at).getTime()+duration*60000);
        await client.query("ROLLBACK");
        await interaction.reply({content:"Ya tienes un turno iniciado. Podrás completarlo <t:"+Math.floor(finish.getTime()/1000)+":R>.",ephemeral:true});
        return;
      }
      const last=row.last_worked_at?new Date(row.last_worked_at):null;
      const next=last?new Date(last.getTime()+cooldown*1000):null;
      if(next&&next>now){await client.query("ROLLBACK");await interaction.reply({content:"Tu próximo turno estará disponible <t:"+Math.floor(next.getTime()/1000)+":R>.",ephemeral:true});return;}
      await client.query("UPDATE economy_user_professions SET shift_started_at=NOW() WHERE user_id=$1 AND profession_key=$2",[interaction.user.id,key]);
      await client.query("COMMIT");
      const finish=new Date(now.getTime()+duration*60000);
      await interaction.reply({content:(m.emoji||"💼")+" Has iniciado tu turno como **"+row.name+"**. Duración: **"+duration+" minutos**.\nVuelve a usar /shift complete después de <t:"+Math.floor(finish.getTime()/1000)+":R> para cobrar y recibir experiencia.",ephemeral:true});
      return;
    }
    if(!row.shift_started_at){
      await client.query("ROLLBACK");
      await interaction.reply({content:"No tienes un turno iniciado en esta profesión. Usa /shift start primero.",ephemeral:true});
      return;
    }
    const finish=new Date(new Date(row.shift_started_at).getTime()+duration*60000);
    if(now<finish){
      await client.query("ROLLBACK");
      await interaction.reply({content:"Tu turno todavía está en curso. Podrás completarlo <t:"+Math.floor(finish.getTime()/1000)+":R>.",ephemeral:true});
      return;
    }
    const day=madridDay();
    const previousDay=row.progress?.last_shift_day||null;
    const streak=previousDay===day?Number(row.progress?.streak_count||1):previousDay===madridDay(new Date(Date.now()-86400000))?Number(row.progress?.streak_count||0)+1:1;
    const streakBonus=Math.min(10,streak)*Number(m.streak_bonus_percent||0);
    const base=Math.max(0,Number(m.base_reward||0));
    const reward=Math.floor(base*(1+streakBonus/100));
    const xpGain=Math.max(0,Number(m.xp_per_shift||0));
    const newXp=Number(row.xp)+xpGain;
    const maxLevel=Number(row.max_level||50);
    const newLevel=Math.min(maxLevel,Math.floor(Math.sqrt(newXp/100))+1);
    const task=Array.isArray(m.tasks)&&m.tasks.length?m.tasks[Math.floor(Math.random()*m.tasks.length)]:"Completar tu jornada profesional";
    const transaction=await applyGlobalEconomyTransaction({
      userId:interaction.user.id,amount:reward,transactionType:"profession_salary",
      idempotencyKey:"profession-shift:"+interaction.id,sourceGuildId:interaction.guildId,
      metadata:{professionKey:key,streak,reward,xpGain}
    });
    if(!transaction.success) throw new Error("No se pudo abonar el salario profesional.");
    await client.query(
      "UPDATE economy_user_professions SET profession_level=$3,xp=$4,last_worked_at=NOW(),shift_started_at=NULL,metadata=metadata || $5::jsonb WHERE user_id=$1 AND profession_key=$2",
      [interaction.user.id,key,newLevel,newXp,JSON.stringify({streak_count:streak,last_shift_day:day})]
    );
    await client.query("COMMIT");
    outcome={name:row.name,emoji:m.emoji||"💼",reward,balance:transaction.balance,xpGain,newLevel,maxLevel,task,streak,streakBonus,promotionEvery:Number(m.promotion_every_levels||5)};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {client.release();}
  await recordWeeklyMissionProgress({guildId:interaction.guildId,userId:interaction.user.id,type:"profession_work",amount:1});
  const promoted=outcome.newLevel>1&&outcome.newLevel%outcome.promotionEvery===0;
  const embed=new EmbedBuilder().setColor(0x57f287).setTitle(outcome.emoji+" Turno completado · "+outcome.name)
    .setDescription("**Tarea:** "+outcome.task+"\nHas recibido **"+outcome.reward.toLocaleString("es-ES")+" 🪙** y **+"+outcome.xpGain+" XP**.")
    .addFields({name:"Nivel profesional",value:outcome.newLevel+"/"+outcome.maxLevel,inline:true},{name:"Racha",value:String(outcome.streak)+" días · +"+outcome.streakBonus+"%",inline:true},{name:"Monedero global",value:outcome.balance.toLocaleString("es-ES")+" 🪙",inline:true});
  if(promoted) embed.setFooter({text:"¡Ascenso profesional alcanzado!"});
  await interaction.reply({embeds:[embed]});
}

export async function handleEconomyRpgProfessionInteraction(interaction) {
  if(interaction.isAutocomplete()){await autocompleteProfessions(interaction);return;}
  if(!interaction.isChatInputCommand()||!interaction.inGuild())return;
  try {
    if(interaction.commandName==="professions") await listProfessions(interaction);
    else if(interaction.commandName==="profession"&&interaction.options.getSubcommand()==="join") await joinProfession(interaction);
    else if(interaction.commandName==="profession"&&interaction.options.getSubcommand()==="status") await professionStatus(interaction);
    else if(interaction.commandName==="shift") await workShift(interaction);
  } catch(error) {
    console.error("[PROFESIONES RPG] Error:",error);
    await interaction.reply({content:"No se pudo completar la operación profesional. Inténtalo de nuevo más tarde.",ephemeral:true}).catch(()=>{});
  }
}

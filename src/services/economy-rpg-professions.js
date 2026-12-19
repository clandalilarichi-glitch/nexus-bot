import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from "discord.js";
import { pool } from "../database/database.js";
import { getGlobalEconomyWallet } from "../database/economy-rpg.js";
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
  if(!result.rowCount){await replyEmbed(interaction, {content:"Todavía no hay profesiones disponibles.",ephemeral:true});return;}
  const lines=result.rows.map(p=>{
    const m=p.metadata||{};
    return (m.emoji||"💼")+" **"+p.name+"** · Requiere nivel "+Number(m.required_level||1)+" · Pago "+Number(m.base_reward||0).toLocaleString("es-ES")+" 🪙 · "+Number(m.xp_per_shift||0)+" XP\n"+(p.description||"");
  });
  const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("💼 Profesiones RPG").setDescription(lines.join("\n\n").slice(0,4000)).setFooter({text:"Usa /profession join para empezar y /shift para completar turnos."});
  await replyEmbed(interaction, {embeds:[embed],ephemeral:true});
}

async function joinProfession(interaction) {
  const key=interaction.options.getString("profesion",true);
  const wallet=await getGlobalEconomyWallet(interaction.user.id);
  const level=Number(wallet.level||1);
  const result=await pool.query("SELECT profession_key,name,metadata FROM economy_professions WHERE profession_key=$1 AND active=TRUE",[key]);
  const profession=result.rows[0];
  if(!profession){await replyEmbed(interaction, {content:"Esa profesión no está disponible. Consulta /professions.",ephemeral:true});return;}
  const required=Number(profession.metadata?.required_level||1);
  if(level<required){await replyEmbed(interaction, {content:"Necesitas nivel global **"+required+"** para acceder a "+profession.name+".",ephemeral:true});return;}
  await pool.query(
    "INSERT INTO economy_user_professions(user_id,profession_key) VALUES($1,$2) ON CONFLICT(user_id,profession_key) DO NOTHING",
    [interaction.user.id,key]
  );
  await replyEmbed(interaction, {content:"¡Ya formas parte de **"+profession.name+"**! Usa /shift start profesion:"+key+" para iniciar tu primer turno.",ephemeral:true});
}

async function professionStatus(interaction) {
  const result=await pool.query(
    `SELECT p.name,p.max_level,p.metadata,up.profession_level,up.xp,up.last_worked_at,up.metadata AS progress
     FROM economy_user_professions up JOIN economy_professions p USING(profession_key)
     WHERE up.user_id=$1 AND p.active=TRUE ORDER BY p.name`,
    [interaction.user.id]
  );
  if(!result.rowCount){await replyEmbed(interaction, {content:"Aún no tienes profesiones. Consulta /professions y elige una con /profession join.",ephemeral:true});return;}
  const lines=result.rows.map(row=>{
    const streak=Number(row.progress?.streak_count||0);
    const next=Number(row.metadata?.promotion_every_levels||5);
    return (row.metadata?.emoji||"💼")+" **"+row.name+"** · Nivel "+row.profession_level+"/"+row.max_level+" · "+Number(row.xp).toLocaleString("es-ES")+" XP · Racha "+streak+" · Próximo ascenso cada "+next+" niveles";
  });
  await replyEmbed(interaction, {content:"**Tus profesiones**\n"+lines.join("\n"),ephemeral:true});
}

function madridDay(date=new Date()) {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Madrid",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
  const values=Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return values.year+"-"+values.month+"-"+values.day;
}

async function runProfessionMinigame(interaction, type, difficulty, task) {
  const level=Math.max(1,Math.min(3,Number(difficulty)||1));
  const symbols=["🔧","⚙️","🧲","💎","🪵","🧭","🪨","🌿"];
  let prompt="",correctIndex=0,labels=[];
  if(type==="math"){
    const max=level===1?12:level===2?35:90;
    const a=1+Math.floor(Math.random()*max);
    const b=1+Math.floor(Math.random()*max);
    const answer=a+b;
    prompt="🧮 **Tarea:** "+task+"\n**Prueba de cálculo**\nResuelve: **"+a+" + "+b+" = ?**";
    const candidates=new Set([answer]);
    while(candidates.size<4){const offset=(Math.floor(Math.random()*9)+1)*(Math.random()<0.5?-1:1);candidates.add(Math.max(0,answer+offset));}
    labels=[...candidates].sort(()=>Math.random()-0.5).map(value=>({label:String(value),correct:value===answer}));
  } else if(type==="memory"){
    const sequence=Array.from({length:level+2},()=>symbols[Math.floor(Math.random()*symbols.length)]);
    const answer=sequence[sequence.length-1];
    prompt="🧠 **Tarea:** "+task+"\n**Memoriza esta secuencia:**\n\n"+sequence.join("  ")+"\n\nObserva los símbolos...";
    const candidates=new Set([answer]);
    while(candidates.size<4)candidates.add(symbols[Math.floor(Math.random()*symbols.length)]);
    labels=[...candidates].sort(()=>Math.random()-0.5).map(value=>({label:value,correct:value===answer}));
  } else {
    const target=symbols[Math.floor(Math.random()*symbols.length)];
    prompt="🎯 **Tarea:** "+task+"\n**Prueba de precisión**\nPulsa el botón que muestra este símbolo: **"+target+"**";
    const candidates=new Set([target]);
    while(candidates.size<4)candidates.add(symbols[Math.floor(Math.random()*symbols.length)]);
    labels=[...candidates].sort(()=>Math.random()-0.5).map(value=>({label:value,correct:value===target}));
  }
  correctIndex=labels.findIndex(option=>option.correct);
  const row=new ActionRowBuilder().addComponents(labels.map((option,index)=>
    new ButtonBuilder().setCustomId("profession_"+interaction.id+"_"+index).setLabel(option.label).setStyle(ButtonStyle.Secondary)
  ));
  await replyEmbed(interaction, {content:prompt,components:type==="memory"?[]:[row],ephemeral:true});
  if(type==="memory"){
    await new Promise(resolve=>setTimeout(resolve,1400+level*450));
    await editReplyEmbed(interaction, {content:"🧠 **¿Cuál fue el último símbolo de la secuencia?**",components:[row]});
  }
  try {
    const message=await interaction.fetchReply();
    const choice=await message.awaitMessageComponent({
      componentType:ComponentType.Button,
      time:Math.max(8000,18000-level*2500),
      filter:button=>button.user.id===interaction.user.id&&button.customId.startsWith("profession_"+interaction.id+"_")
    });
    const selected=Number(choice.customId.split("_").at(-1));
    await choice.deferUpdate();
    const success=selected===correctIndex;
    await editReplyEmbed(interaction, {content:success?"✅ **¡Prueba superada!** Has completado el desafío profesional.":"❌ **Prueba fallida.** Has completado el turno, pero con una recompensa reducida.",components:[]});
    return success;
  } catch(error) {
    if(error?.code!=="InteractionCollectorError") throw error;
    await editReplyEmbed(interaction, {content:"⌛ **Se agotó el tiempo.** El turno se registra como prueba fallida y la recompensa será reducida.",components:[]}).catch(()=>{});
    return false;
  }
}

async function isProfessionsEnabled(guildId) {
  const result=await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[guildId]);
  const rpg=result.rows[0]?.settings?.rpg;
  return rpg?.enabled!==false&&rpg?.activities?.professions?.enabled!==false;
}

async function workShift(interaction) {
  const action=interaction.options.getSubcommand();
  const key=interaction.options.getString("profesion",true);
  const config=await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[interaction.guildId]);
  const rpg=config.rows[0]?.settings?.rpg||{enabled:true,activities:{}};
  if(rpg.enabled===false||rpg.activities?.professions?.enabled===false){await replyEmbed(interaction, {content:"Las profesiones RPG están desactivadas en este servidor.",ephemeral:true});return;}
  const globalWallet=await getGlobalEconomyWallet(interaction.user.id);

  if(action==="start"){
    const client=await pool.connect();
    let startedAt;
    let professionName;
    let emoji="💼";
    let duration=10;
    try {
      await client.query("BEGIN");
      const result=await client.query(
        `SELECT p.name,p.active,p.metadata,up.shift_started_at,up.last_worked_at
         FROM economy_professions p JOIN economy_user_professions up USING(profession_key)
         WHERE p.profession_key=$1 AND up.user_id=$2 FOR UPDATE OF up`,
        [key,interaction.user.id]
      );
      const row=result.rows[0];
      if(!row||!row.active){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No perteneces a esa profesión o ya no está disponible. Usa /profession join para apuntarte.",ephemeral:true});return;}
      const m=row.metadata||{};
      duration=Math.max(1,Number(m.shift_duration_minutes||10));
      const cooldown=Math.max(0,Number(m.cooldown_seconds||1800));
      const now=new Date();
      if(row.shift_started_at){
        const finish=new Date(new Date(row.shift_started_at).getTime()+duration*60000);
        await client.query("ROLLBACK");
        await replyEmbed(interaction, {content:"Ya tienes un turno iniciado. Podrás completarlo <t:"+Math.floor(finish.getTime()/1000)+":R>.",ephemeral:true});
        return;
      }
      const last=row.last_worked_at?new Date(row.last_worked_at):null;
      const next=last?new Date(last.getTime()+cooldown*1000):null;
      if(next&&next>now){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Tu próximo turno estará disponible <t:"+Math.floor(next.getTime()/1000)+":R>.",ephemeral:true});return;}
      const updated=await client.query(
        "UPDATE economy_user_professions SET shift_started_at=NOW() WHERE user_id=$1 AND profession_key=$2 AND shift_started_at IS NULL RETURNING shift_started_at",
        [interaction.user.id,key]
      );
      if(!updated.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No se pudo iniciar el turno. Inténtalo de nuevo.",ephemeral:true});return;}
      startedAt=updated.rows[0].shift_started_at;
      professionName=row.name;
      emoji=m.emoji||"💼";
      await client.query("COMMIT");
    } catch(error) {
      await client.query("ROLLBACK").catch(()=>{});
      throw error;
    } finally {client.release();}
    const finish=new Date(new Date(startedAt).getTime()+duration*60000);
    await replyEmbed(interaction, {content:emoji+" Has iniciado tu turno como **"+professionName+"**. Duración: **"+duration+" minutos**.\nVuelve a usar /shift complete después de <t:"+Math.floor(finish.getTime()/1000)+":R> para cobrar y recibir experiencia.",ephemeral:true});
    return;
  }

  // Primera lectura sin bloqueo: el minijuego nunca mantiene una transacción SQL abierta.
  const initial=await pool.query(
    `SELECT p.name,p.active,p.max_level,p.metadata,up.profession_level,up.xp,up.last_worked_at,up.shift_started_at,up.metadata AS progress
     FROM economy_professions p JOIN economy_user_professions up USING(profession_key)
     WHERE p.profession_key=$1 AND up.user_id=$2`,
    [key,interaction.user.id]
  );
  const initialRow=initial.rows[0];
  if(!initialRow||!initialRow.active){await replyEmbed(interaction, {content:"No perteneces a esa profesión o ya no está disponible.",ephemeral:true});return;}
  if(!initialRow.shift_started_at){await replyEmbed(interaction, {content:"No tienes un turno iniciado en esta profesión. Usa /shift start primero.",ephemeral:true});return;}
  const startedAt=new Date(initialRow.shift_started_at);
  const initialMeta=initialRow.metadata||{};
  const initialDuration=Math.max(1,Number(initialMeta.shift_duration_minutes||10));
  const initialFinish=new Date(startedAt.getTime()+initialDuration*60000);
  if(new Date()<initialFinish){await replyEmbed(interaction, {content:"Tu turno todavía está en curso. Podrás completarlo <t:"+Math.floor(initialFinish.getTime()/1000)+":R>.",ephemeral:true});return;}

  const task=Array.isArray(initialMeta.tasks)&&initialMeta.tasks.length?initialMeta.tasks[Math.floor(Math.random()*initialMeta.tasks.length)]:"Completar tu jornada profesional";
  const minigameSuccess=await runProfessionMinigame(interaction,initialMeta.minigame_type||"precision",initialMeta.difficulty||1,task);

  // El bloqueo se adquiere después del minijuego. Se vuelve a validar el turno para
  // impedir que dos interacciones cobren el mismo trabajo.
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
    if(!row||!row.active||!row.shift_started_at||new Date(row.shift_started_at).getTime()!==startedAt.getTime()){
      await client.query("ROLLBACK");
      await followUpEmbed(interaction, {content:"Este turno ya fue completado o ha cambiado. No se ha realizado otro cobro.",ephemeral:true});
      return;
    }
    const m=row.metadata||{};
    const duration=Math.max(1,Number(m.shift_duration_minutes||10));
    if(new Date()<new Date(startedAt.getTime()+duration*60000)){
      await client.query("ROLLBACK");
      await followUpEmbed(interaction, {content:"La duración del turno ha cambiado y todavía no ha terminado. Vuelve a intentarlo cuando finalice.",ephemeral:true});
      return;
    }

    const day=madridDay();
    const previousDate=new Date(day+"T12:00:00.000Z");
    previousDate.setUTCDate(previousDate.getUTCDate()-1);
    const previousDay=madridDay(previousDate);
    const previousShiftDay=row.progress?.last_shift_day||null;
    const streak=previousShiftDay===day?Number(row.progress?.streak_count||1):previousShiftDay===previousDay?Number(row.progress?.streak_count||0)+1:1;
    const streakBonus=Math.min(100,Math.min(10,streak)*Number(m.streak_bonus_percent||0));
    const base=Math.max(0,Number(m.base_reward||0));
    const calculatedReward=Math.floor(base*(1+streakBonus/100)*(minigameSuccess?1+Number(m.difficulty||1)*0.1:0.25));
    const xpGain=Math.max(0,Math.floor(Number(m.xp_per_shift||0)*(minigameSuccess?1:0.5)));
    const newXp=Number(row.xp)+xpGain;
    const maxLevel=Number(row.max_level||50);
    const newLevel=Math.min(maxLevel,Math.floor(Math.sqrt(newXp/100))+1);
    const shiftKey="profession-shift:"+interaction.user.id+":"+key+":"+startedAt.getTime();

    await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    const walletResult=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    const duplicate=await client.query(
      "SELECT balance_after FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2",
      [interaction.user.id,shiftKey]
    );
    let balance=Number(walletResult.rows[0].balance);
    let paidReward=0;
    if(duplicate.rowCount){
      // Recuperación segura de turnos que pudieran haberse pagado con la versión anterior.
      balance=Number(duplicate.rows[0].balance_after);
    } else if(calculatedReward>0){
      const next=balance+calculatedReward;
      if(!Number.isSafeInteger(next)) throw new Error("El salario profesional supera el límite numérico seguro.");
      await client.query(
        `INSERT INTO economy_global_transactions
         (user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata)
         VALUES($1,$2,$3,'profession_salary',$4,$5,$6::jsonb)`,
        [interaction.user.id,calculatedReward,next,interaction.guildId,shiftKey,JSON.stringify({professionKey:key,streak,reward:calculatedReward,xpGain})]
      );
      await client.query(
        `UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW()
         WHERE user_id=$1`,
        [interaction.user.id,next,calculatedReward]
      );
      balance=next;
      paidReward=calculatedReward;
    }

    await client.query(
      "UPDATE economy_user_professions SET profession_level=$3,xp=$4,last_worked_at=NOW(),shift_started_at=NULL,metadata=metadata || $5::jsonb WHERE user_id=$1 AND profession_key=$2",
      [interaction.user.id,key,newLevel,newXp,JSON.stringify({streak_count:streak,last_shift_day:day})]
    );
    await client.query("COMMIT");
    outcome={name:row.name,emoji:m.emoji||"💼",reward:paidReward,balance,xpGain,oldLevel:Number(row.profession_level),newLevel,maxLevel,task,streak,streakBonus,promotionEvery:Number(m.promotion_every_levels||5),minigameSuccess};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {client.release();}

  await recordWeeklyMissionProgress({guildId:interaction.guildId,userId:interaction.user.id,type:"profession_work",amount:1}).catch(error=>console.error("[PROFESIONES RPG] No se pudo registrar la misión semanal:",error));
  const promoted=Math.floor(outcome.newLevel/outcome.promotionEvery)>Math.floor(outcome.oldLevel/outcome.promotionEvery);
  const embed=new EmbedBuilder().setColor(0x57f287).setTitle(outcome.emoji+" Turno completado · "+outcome.name)
    .setDescription("**Tarea:** "+outcome.task+"\nHas recibido **"+outcome.reward.toLocaleString("es-ES")+" 🪙** y **+"+outcome.xpGain+" XP**.")
    .addFields({name:"Nivel profesional",value:outcome.newLevel+"/"+outcome.maxLevel,inline:true},{name:"Racha",value:String(outcome.streak)+" días · +"+outcome.streakBonus+"%",inline:true},{name:"Monedero global",value:outcome.balance.toLocaleString("es-ES")+" 🪙",inline:true});
  if(promoted) embed.setFooter({text:"¡Ascenso profesional alcanzado!"});
  await editReplyEmbed(interaction, {embeds:[embed],components:[]});
}

export async function handleEconomyRpgProfessionInteraction(interaction) {
  if(!["profession","shift","professions"].includes(interaction.commandName))return;
  if(interaction.isAutocomplete()){
    if(interaction.commandName==="profession"&&interaction.options.getSubcommand(false)!=="join"){await interaction.respond([]);return;}
    if(!(await isProfessionsEnabled(interaction.guildId))){await interaction.respond([]);return;}
    await autocompleteProfessions(interaction);return;
  }
  if(!interaction.isChatInputCommand()||!interaction.inGuild())return;
  try {
    if(!(await isProfessionsEnabled(interaction.guildId))){
      await replyEmbed(interaction, {content:"Las profesiones RPG están desactivadas en este servidor.",ephemeral:true});
      return;
    }
    if(interaction.commandName==="professions") await listProfessions(interaction);
    else if(interaction.commandName==="profession"&&interaction.options.getSubcommand()==="join") await joinProfession(interaction);
    else if(interaction.commandName==="profession"&&interaction.options.getSubcommand()==="status") await professionStatus(interaction);
    else if(interaction.commandName==="shift") await workShift(interaction);
  } catch(error) {
    console.error("[PROFESIONES RPG] Error:",error);
    const response={content:"No se pudo completar la operación profesional. Inténtalo de nuevo más tarde.",ephemeral:true};
    if(interaction.replied||interaction.deferred) await followUpEmbed(interaction, response).catch(()=>{});
    else await replyEmbed(interaction, response).catch(()=>{});
  }
}

import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { randomInt } from "node:crypto";
import { pool } from "../database/database.js";

const LOTTERY_TICKET_PRICE = 100;
const LOTTERY_MAX_TICKETS_PER_USER = 20;
const LOTTERY_ROUND_HOURS = 24;

export const economyLotteryCommandDefinitions = [
  new SlashCommandBuilder().setName("lottery").setDescription("Participa en la lotería global de NEXUS.")
    .addSubcommand(s=>s.setName("info").setDescription("Consulta el bote, el cierre y tus boletos."))
    .addSubcommand(s=>s.setName("buy").setDescription("Compra boletos para el sorteo actual.")
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Número de boletos (máximo 20 por sorteo).").setMinValue(1).setMaxValue(20).setRequired(true)))
    .addSubcommand(s=>s.setName("history").setDescription("Consulta los últimos sorteos y ganadores."))
    .toJSON()
];

async function withLotteryLock(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('nexus-global-lottery',0))");
}

async function ensureOpenRound(client) {
  const found=await client.query("SELECT * FROM economy_lottery_rounds WHERE status='open' ORDER BY round_id DESC LIMIT 1 FOR UPDATE");
  if(found.rowCount)return found.rows[0];
  const created=await client.query(
    "INSERT INTO economy_lottery_rounds(status,pot,ticket_price,starts_at,closes_at) VALUES('open',0,$1,NOW(),NOW()+($2::int*INTERVAL '1 hour')) RETURNING *",
    [LOTTERY_TICKET_PRICE,LOTTERY_ROUND_HOURS]
  );
  return created.rows[0];
}

export async function processEconomyLottery() {
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await withLotteryLock(client);
    const round=await ensureOpenRound(client);
    if(new Date(round.closes_at).getTime()>Date.now()){
      await client.query("COMMIT");
      return {processed:false,roundId:Number(round.round_id)};
    }
    const tickets=await client.query("SELECT COUNT(*)::int AS total FROM economy_lottery_tickets WHERE round_id=$1",[round.round_id]);
    const ticketCount=Number(tickets.rows[0].total);
    let winnerId=null,winningTicketId=null,prize=0,carryover=Number(round.pot);
    if(ticketCount>0&&Number(round.pot)>0){
      const offset=randomInt(0,ticketCount);
      const chosen=await client.query(
        "SELECT ticket_id,user_id FROM economy_lottery_tickets WHERE round_id=$1 ORDER BY ticket_id OFFSET $2 LIMIT 1",
        [round.round_id,offset]
      );
      if(!chosen.rowCount)throw new Error("No se pudo seleccionar el boleto ganador.");
      winnerId=chosen.rows[0].user_id;
      winningTicketId=Number(chosen.rows[0].ticket_id);
      prize=Number(round.pot);
      carryover=0;
      await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[winnerId]);
      const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[winnerId]);
      const balanceAfter=Number(wallet.rows[0].balance)+prize;
      if(!Number.isSafeInteger(balanceAfter))throw new Error("El premio supera el límite seguro del monedero.");
      await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",[winnerId,balanceAfter,prize]);
      await client.query(
        "INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,idempotency_key,metadata) VALUES($1,$2,$3,'lottery_prize',$4,$5::jsonb) ON CONFLICT DO NOTHING",
        [winnerId,prize,balanceAfter,"lottery-prize:"+round.round_id,JSON.stringify({roundId:Number(round.round_id),winningTicketId,ticketCount})]
      );
    }
    await client.query(
      "UPDATE economy_lottery_rounds SET status='drawn',winner_user_id=$2,winning_ticket_id=$3,drawn_at=NOW(),ticket_count=$4 WHERE round_id=$1",
      [round.round_id,winnerId,winningTicketId,ticketCount]
    );
    const next=await client.query(
      "INSERT INTO economy_lottery_rounds(status,pot,ticket_price,starts_at,closes_at) VALUES('open',$1,$2,NOW(),NOW()+($3::int*INTERVAL '1 hour')) RETURNING round_id",
      [carryover,Number(round.ticket_price),LOTTERY_ROUND_HOURS]
    );
    await client.query("COMMIT");
    if(winnerId)console.log("[LOTERÍA] Sorteo "+round.round_id+": ganador "+winnerId+" · premio "+prize+" monedas.");
    else console.log("[LOTERÍA] Sorteo "+round.round_id+" sin boletos; bote acumulado.");
    return {processed:true,roundId:Number(round.round_id),winnerId,prize,nextRoundId:Number(next.rows[0].round_id),carryover};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    console.error("[LOTERÍA] Error procesando el sorteo:",error);
    return {processed:false,error};
  } finally { client.release(); }
}

async function showLotteryInfo(interaction) {
  const client=await pool.connect();
  let round;
  let owned=0;
  try {
    await client.query("BEGIN");
    await withLotteryLock(client);
    round=await ensureOpenRound(client);
    const count=await client.query("SELECT COUNT(*)::int AS total FROM economy_lottery_tickets WHERE round_id=$1 AND user_id=$2",[round.round_id,interaction.user.id]);
    owned=Number(count.rows[0].total);
    await client.query("COMMIT");
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { client.release(); }
  const total=Number(round.ticket_count||0);
  const close=Math.floor(new Date(round.closes_at).getTime()/1000);
  const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("🎟️ Lotería global NEXUS")
    .setDescription("El bote crece con cada boleto. Si un sorteo termina sin participantes, el premio se acumula para el siguiente.")
    .addFields(
      {name:"Bote actual",value:Number(round.pot).toLocaleString("es-ES")+" 🪙",inline:true},
      {name:"Precio por boleto",value:Number(round.ticket_price).toLocaleString("es-ES")+" 🪙",inline:true},
      {name:"Boletos vendidos",value:total.toLocaleString("es-ES"),inline:true},
      {name:"Tus boletos",value:owned+"/"+LOTTERY_MAX_TICKETS_PER_USER,inline:true},
      {name:"Cierre del sorteo",value:"<t:"+close+":R>",inline:true},
      {name:"Límite",value:LOTTERY_MAX_TICKETS_PER_USER+" boletos por persona y sorteo",inline:true}
    ).setFooter({text:"Sorteos automáticos cada 24 horas · Monedas virtuales globales"});
  await replyEmbed(interaction, {embeds:[embed],ephemeral:true});
}

async function buyLotteryTickets(interaction) {
  const quantity=interaction.options.getInteger("cantidad",true);
  const client=await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    await withLotteryLock(client);
    const round=await ensureOpenRound(client);
    if(new Date(round.closes_at).getTime()<=Date.now()){
      await client.query("COMMIT");
      await replyEmbed(interaction, {content:"El sorteo está cerrándose. Espera a que se abra la siguiente ronda para comprar boletos.",ephemeral:true});
      return;
    }
    const duplicate=await client.query("SELECT balance_after FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2",[interaction.user.id,"lottery-buy:"+interaction.id]);
    if(duplicate.rowCount){
      await client.query("COMMIT");
      await replyEmbed(interaction, {content:"Esta compra ya se había procesado.",ephemeral:true});
      return;
    }
    const owned=await client.query("SELECT COUNT(*)::int AS total FROM economy_lottery_tickets WHERE round_id=$1 AND user_id=$2",[round.round_id,interaction.user.id]);
    if(Number(owned.rows[0].total)+quantity>LOTTERY_MAX_TICKETS_PER_USER){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Ya tienes "+owned.rows[0].total+" boletos. El máximo es "+LOTTERY_MAX_TICKETS_PER_USER+" por sorteo.",ephemeral:true});
      return;
    }
    const cost=Number(round.ticket_price)*quantity;
    await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    const balance=Number(wallet.rows[0].balance);
    if(balance<cost){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Necesitas "+cost.toLocaleString("es-ES")+" 🪙 y tu saldo global es "+balance.toLocaleString("es-ES")+" 🪙.",ephemeral:true});
      return;
    }
    const after=balance-cost;
    await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,after,cost]);
    await client.query(
      "INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'lottery_ticket',$4,$5,$6::jsonb)",
      [interaction.user.id,-cost,after,interaction.guildId,"lottery-buy:"+interaction.id,JSON.stringify({roundId:Number(round.round_id),quantity,ticketPrice:Number(round.ticket_price)})]
    );
    for(let i=0;i<quantity;i++){
      await client.query("INSERT INTO economy_lottery_tickets(round_id,user_id,price_paid) VALUES($1,$2,$3)",[round.round_id,interaction.user.id,Number(round.ticket_price)]);
    }
    await client.query("UPDATE economy_lottery_rounds SET pot=pot+$2,ticket_count=ticket_count+$3 WHERE round_id=$1",[round.round_id,cost,quantity]);
    await client.query("COMMIT");
    result={quantity,cost,after,pot:Number(round.pot)+cost,closesAt:round.closes_at};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    console.error("[LOTERÍA] Error comprando boletos:",error);
    await replyEmbed(interaction, {content:"No se pudo completar la compra. No se ha cobrado nada.",ephemeral:true}).catch(()=>{});
    return;
  } finally { client.release(); }
  await replyEmbed(interaction, {content:"🎟️ Has comprado **"+result.quantity+" boletos** por **"+result.cost.toLocaleString("es-ES")+" 🪙**.\nBote acumulado: **"+result.pot.toLocaleString("es-ES")+" 🪙**.\nSaldo global: **"+result.after.toLocaleString("es-ES")+" 🪙**. El sorteo cierra <t:"+Math.floor(new Date(result.closesAt).getTime()/1000)+":R>.",ephemeral:true});
}

async function showLotteryHistory(interaction) {
  const rows=await pool.query(
    "SELECT round_id,pot,ticket_count,winner_user_id,drawn_at FROM economy_lottery_rounds WHERE status='drawn' ORDER BY drawn_at DESC LIMIT 10"
  );
  if(!rows.rowCount){await replyEmbed(interaction, {content:"Todavía no se ha celebrado ningún sorteo.",ephemeral:true});return;}
  const lines=rows.rows.map(r=>{
    const winner=r.winner_user_id?"Ganador: <@"+r.winner_user_id+">":"Sin ganador · bote acumulado";
    return "**Sorteo #"+r.round_id+"** · "+Number(r.pot).toLocaleString("es-ES")+" 🪙 · "+Number(r.ticket_count)+" boletos\n"+winner+" · <t:"+Math.floor(new Date(r.drawn_at).getTime()/1000)+":R>";
  });
  await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("📜 Últimos sorteos").setDescription(lines.join("\n\n").slice(0,3900))],ephemeral:true});
}

export async function handleEconomyLotteryInteraction(interaction) {
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="lottery")return;
  try {
    const sub=interaction.options.getSubcommand();
    if(sub==="info")await showLotteryInfo(interaction);
    else if(sub==="buy")await buyLotteryTickets(interaction);
    else if(sub==="history")await showLotteryHistory(interaction);
  } catch(error) {
    console.error("[LOTERÍA] Error:",error);
    await replyEmbed(interaction, {content:"No se pudo procesar la lotería. Inténtalo de nuevo más tarde.",ephemeral:true}).catch(()=>{});
  }
}

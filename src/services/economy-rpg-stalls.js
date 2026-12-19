import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

const STALL_CREATE_COST=5000;
const STALL_MAX_LEVEL=10;

export const economyRpgStallCommandDefinitions=[
  new SlashCommandBuilder().setName("stall").setDescription("Crea y mejora tu puesto personal del mercado RPG.")
    .addSubcommand(s=>s.setName("create").setDescription("Abre tu propio puesto en el mercado.")
      .addStringOption(o=>o.setName("nombre").setDescription("Nombre de tu puesto.").setRequired(true).setMinLength(3).setMaxLength(60)))
    .addSubcommand(s=>s.setName("upgrade").setDescription("Mejora tu puesto para ganar más espacios y descuentos."))
    .addSubcommand(s=>s.setName("rename").setDescription("Cambia el nombre de tu puesto.")
      .addStringOption(o=>o.setName("nombre").setDescription("Nuevo nombre.").setRequired(true).setMinLength(3).setMaxLength(60)))
    .addSubcommand(s=>s.setName("describe").setDescription("Actualiza la descripción pública de tu puesto.")
      .addStringOption(o=>o.setName("texto").setDescription("Descripción (máximo 240 caracteres).").setRequired(true).setMaxLength(240)))
    .addSubcommand(s=>s.setName("info").setDescription("Consulta tu puesto o el de otro jugador.")
      .addUserOption(o=>o.setName("usuario").setDescription("Jugador cuyo puesto quieres consultar.").setRequired(false)))
    .addSubcommand(s=>s.setName("visit").setDescription("Visita el escaparate de otro jugador.")
      .addUserOption(o=>o.setName("usuario").setDescription("Propietario del puesto.").setRequired(true)))
    .toJSON()
];

export async function getMarketStallBenefits(client,userId,lock=false) {
  const result=await client.query(
    "SELECT stall_name,level FROM economy_market_stalls WHERE owner_id=$1"+(lock?" FOR SHARE":""),
    [userId]
  );
  if(!result.rowCount)return {exists:false,level:0,extraSlots:0,feeDiscount:0,stallName:null};
  const level=Number(result.rows[0].level);
  return {exists:true,level,extraSlots:level*3,feeDiscount:Math.min(2.25,Math.max(0,(level-1)*0.25)),stallName:result.rows[0].stall_name};
}

async function createStall(interaction) {
  const name=interaction.options.getString("nombre",true).trim();
  if(name.length<3||name.length>60){await replyEmbed(interaction, {content:"El nombre del puesto debe tener entre 3 y 60 caracteres útiles.",ephemeral:true});return;}
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    const existing=await client.query("SELECT stall_name FROM economy_market_stalls WHERE owner_id=$1 FOR UPDATE",[interaction.user.id]);
    if(existing.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Ya tienes un puesto llamado **"+existing.rows[0].stall_name+"**. Puedes mejorarlo o cambiar su nombre.",ephemeral:true});return;}
    await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    if(Number(wallet.rows[0].balance)<STALL_CREATE_COST){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Crear un puesto cuesta "+STALL_CREATE_COST.toLocaleString("es-ES")+" 🪙. Tu saldo no es suficiente.",ephemeral:true});return;}
    const after=Number(wallet.rows[0].balance)-STALL_CREATE_COST;
    await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,after,STALL_CREATE_COST]);
    await client.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_stall_create',$4,$5,$6::jsonb)",[interaction.user.id,-STALL_CREATE_COST,after,interaction.guildId,"stall-create:"+interaction.id,JSON.stringify({name})]);
    await client.query("INSERT INTO economy_market_stalls(owner_id,stall_name) VALUES($1,$2)",[interaction.user.id,name]);
    await client.query("COMMIT");
    await replyEmbed(interaction, {content:"🏪 Has abierto **"+name+"**. Tu puesto empieza en nivel 1 con 3 espacios adicionales para anuncios. Saldo: "+after.toLocaleString("es-ES")+" 🪙.",ephemeral:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("[PUESTOS RPG] Crear:",error);await replyEmbed(interaction, {content:"No se pudo crear tu puesto.",ephemeral:true}).catch(()=>{});}
  finally{client.release();}
}

async function upgradeStall(interaction) {
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const stall=await client.query("SELECT stall_name,level FROM economy_market_stalls WHERE owner_id=$1 FOR UPDATE",[interaction.user.id]);
    if(!stall.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Todavía no tienes un puesto. Créalo con /stall create.",ephemeral:true});return;}
    const level=Number(stall.rows[0].level);
    if(level>=STALL_MAX_LEVEL){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Tu puesto ya ha alcanzado el nivel máximo ("+STALL_MAX_LEVEL+").",ephemeral:true});return;}
    const cost=10000*level;
    await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[interaction.user.id]);
    const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
    if(Number(wallet.rows[0].balance)<cost){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"La mejora cuesta "+cost.toLocaleString("es-ES")+" 🪙. Tu saldo no es suficiente.",ephemeral:true});return;}
    const after=Number(wallet.rows[0].balance)-cost,newLevel=level+1;
    await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,after,cost]);
    await client.query("UPDATE economy_market_stalls SET level=$2,updated_at=NOW() WHERE owner_id=$1",[interaction.user.id,newLevel]);
    await client.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_stall_upgrade',$4,$5,$6::jsonb)",[interaction.user.id,-cost,after,interaction.guildId,"stall-upgrade:"+interaction.id,JSON.stringify({from:level,to:newLevel})]);
    await client.query("COMMIT");
    const benefits=await getMarketStallBenefits(pool,interaction.user.id);
    await replyEmbed(interaction, {content:"🔧 **"+stall.rows[0].stall_name+"** ha subido al nivel "+newLevel+". Ahora tienes "+benefits.extraSlots+" espacios adicionales y un descuento de "+benefits.feeDiscount.toFixed(2)+" puntos en la comisión de publicación. Saldo: "+after.toLocaleString("es-ES")+" 🪙.",ephemeral:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("[PUESTOS RPG] Mejora:",error);await replyEmbed(interaction, {content:"No se pudo mejorar tu puesto.",ephemeral:true}).catch(()=>{});}
  finally{client.release();}
}

async function editStall(interaction,field) {
  const value=interaction.options.getString(field==="name"?"nombre":"texto",true).trim();
  if(field==="name"&&(value.length<3||value.length>60)){await replyEmbed(interaction, {content:"El nombre del puesto debe tener entre 3 y 60 caracteres útiles.",ephemeral:true});return;}
  if(field==="description"&&value.length>240){await replyEmbed(interaction, {content:"La descripción no puede superar 240 caracteres.",ephemeral:true});return;}
  const result=await pool.query(
    "UPDATE economy_market_stalls SET "+(field==="name"?"stall_name":"description")+"=$2,updated_at=NOW() WHERE owner_id=$1 RETURNING stall_name",
    [interaction.user.id,value]
  );
  if(!result.rowCount){await replyEmbed(interaction, {content:"Todavía no tienes un puesto. Créalo con /stall create.",ephemeral:true});return;}
  await replyEmbed(interaction, {content:field==="name"?"El nombre de tu puesto ahora es **"+result.rows[0].stall_name+"**.":"Descripción del puesto actualizada.",ephemeral:true});
}

async function showStall(interaction,ownerId) {
  const [stall,counts]=await Promise.all([
    pool.query("SELECT owner_id,stall_name,description,level,created_at FROM economy_market_stalls WHERE owner_id=$1",[ownerId]),
    pool.query("SELECT COUNT(*)::int AS total FROM economy_market_listings WHERE seller_id=$1 AND status='active' AND expires_at>NOW()",[ownerId])
  ]);
  if(!stall.rowCount){await replyEmbed(interaction, {content:"Este jugador todavía no tiene un puesto en el mercado.",ephemeral:true});return;}
  const row=stall.rows[0],level=Number(row.level),extraSlots=level*3,discount=Math.min(2.25,Math.max(0,(level-1)*0.25));
  const listings=Number(counts.rows[0].total);
  await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🏪 "+row.stall_name)
    .setDescription(row.description||"Este puesto todavía no tiene descripción.")
    .addFields(
      {name:"Propietario",value:"<@"+ownerId+">",inline:true},
      {name:"Nivel",value:String(level)+"/"+STALL_MAX_LEVEL,inline:true},
      {name:"Anuncios activos",value:String(listings),inline:true},
      {name:"Espacios adicionales",value:"+"+extraSlots,inline:true},
      {name:"Descuento en comisión",value:discount.toFixed(2)+" puntos",inline:true},
      {name:"Abierto desde",value:"<t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":D>",inline:true}
    )],ephemeral:true});
}

async function visitStall(interaction,ownerId) {
  const stall=await pool.query("SELECT stall_name,description FROM economy_market_stalls WHERE owner_id=$1",[ownerId]);
  if(!stall.rowCount){await replyEmbed(interaction, {content:"Este jugador todavía no tiene un puesto en el mercado.",ephemeral:true});return;}
  const listings=await pool.query(
    "SELECT l.listing_id,l.quantity,l.unit_price,l.instance_id,i.name,ii.upgrade_level,ii.durability,ii.max_durability,l.metadata->>'listing_type' AS listing_type FROM economy_market_listings l JOIN economy_items i USING(item_key) LEFT JOIN economy_item_instances ii ON ii.instance_id=l.instance_id WHERE l.seller_id=$1 AND l.status='active' AND l.expires_at>NOW() ORDER BY l.created_at DESC LIMIT 12",
    [ownerId]
  );
  const lines=listings.rows.map(x=>"• **"+x.name+"**"+(x.instance_id?" · Herramienta Nv."+x.upgrade_level+" · "+(x.durability===null?"sin desgaste":x.durability+"/"+x.max_durability):" ×"+Number(x.quantity))+" · "+(x.listing_type==="auction"?"Subasta desde ":"Precio ")+Number(x.unit_price).toLocaleString("es-ES")+" 🪙 · ID: "+x.listing_id);
  await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🛍️ Escaparate · "+stall.rows[0].stall_name)
    .setDescription((stall.rows[0].description||"Sin descripción.")+"\n\n"+(lines.join("\n")||"Este puesto todavía no tiene anuncios activos.").slice(0,3500))
    .setFooter({text:"Para comprar, usa /market buy con el ID del anuncio."})],ephemeral:true});
}

export async function handleEconomyRpgStallInteraction(interaction) {
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="stall")return;
  try {
    const sub=interaction.options.getSubcommand();
    if(sub==="create")await createStall(interaction);
    else if(sub==="upgrade")await upgradeStall(interaction);
    else if(sub==="rename")await editStall(interaction,"name");
    else if(sub==="describe")await editStall(interaction,"description");
    else if(sub==="info")await showStall(interaction,interaction.options.getUser("usuario")?.id||interaction.user.id);
    else if(sub==="visit")await visitStall(interaction,interaction.options.getUser("usuario",true).id);
  }catch(error){
    console.error("[PUESTOS RPG] Error:",error);
    await replyEmbed(interaction, {content:"No se pudo gestionar el puesto del mercado.",ephemeral:true}).catch(()=>{});
  }
}

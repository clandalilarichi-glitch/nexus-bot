import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordRpgMissionProgress } from "./economy.js";
import { getMarketStallBenefits } from "./economy-rpg-stalls.js";

export const economyRpgMarketCommandDefinitions = [
  new SlashCommandBuilder().setName("market").setDescription("Compra y vende objetos RPG entre jugadores.")
    .addSubcommand(s=>s.setName("browse").setDescription("Consulta los anuncios activos del mercado.")
      .addStringOption(o=>o.setName("buscar").setDescription("Filtra por nombre de objeto.").setRequired(false)))
    .addSubcommand(s=>s.setName("sell").setDescription("Publica objetos de tu inventario en el mercado.")
      .addStringOption(o=>o.setName("objeto").setDescription("Objeto que quieres vender.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad que vas a publicar.").setRequired(true).setMinValue(1).setMaxValue(1000000))
      .addIntegerOption(o=>o.setName("precio").setDescription("Precio por unidad en monedas.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand(s=>s.setName("selltool").setDescription("Publica una herramienta individual conservando sus mejoras y durabilidad.")
      .addStringOption(o=>o.setName("herramienta").setDescription("Herramienta individual que quieres vender.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("precio").setDescription("Precio total de la herramienta en monedas.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand(s=>s.setName("buy").setDescription("Compra unidades de un anuncio.")
      .addStringOption(o=>o.setName("anuncio").setDescription("ID del anuncio.").setRequired(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Unidades que quieres comprar.").setRequired(true).setMinValue(1).setMaxValue(1000000)))
    .addSubcommand(s=>s.setName("cancel").setDescription("Retira uno de tus anuncios y recupera lo no vendido.")
      .addStringOption(o=>o.setName("anuncio").setDescription("ID del anuncio.").setRequired(true)))
    .addSubcommand(s=>s.setName("mine").setDescription("Consulta tus anuncios activos."))
    .addSubcommand(s=>s.setName("history").setDescription("Consulta tu historial reciente del mercado."))
    .addSubcommand(s=>s.setName("auction").setDescription("Subasta un lote de objetos RPG.")
      .addStringOption(o=>o.setName("objeto").setDescription("Objeto que vas a subastar.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad del lote.").setRequired(true).setMinValue(1).setMaxValue(1000000))
      .addIntegerOption(o=>o.setName("precio_inicial").setDescription("Puja inicial total del lote.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand(s=>s.setName("auctiontool").setDescription("Subasta una herramienta individual.")
      .addStringOption(o=>o.setName("herramienta").setDescription("Herramienta que vas a subastar.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("precio_inicial").setDescription("Puja inicial.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand(s=>s.setName("bid").setDescription("Realiza una puja por una subasta activa.")
      .addStringOption(o=>o.setName("anuncio").setDescription("ID de la subasta.").setRequired(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Importe total de tu puja.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .toJSON()
];

async function getMarketSettings(guildId) {
  const result=await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[guildId]);
  const settings=result.rows[0]?.settings||{};
  const rpg=settings.rpg||{};
  const activity=rpg.activities?.market||{enabled:true};
  const market={enabled:true,listing_fee_percent:2,sale_tax_percent:5,max_active_listings:10,listing_duration_hours:168,min_unit_price:1,max_unit_price:100000000,allow_auctions:false,auction_min_increment:10,auction_duration_hours:48,max_quantity:10000,...(rpg.market_settings||{})};
  return {enabled:rpg.enabled!==false&&activity.enabled!==false&&market.enabled,market};
}

async function ensureWallet(client,userId) {
  await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
  await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
}

async function addInventory(client,userId,itemKey,quantity) {
  await client.query(`INSERT INTO economy_global_inventory(user_id,item_key,quantity)
    VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE
    SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()`,[userId,itemKey,quantity]);
}

async function expireListings() {
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const rows=await client.query("SELECT listing_id,seller_id,item_key,quantity,unit_price,instance_id,metadata FROM economy_market_listings WHERE status='active' AND expires_at<=NOW() AND COALESCE(metadata->>'listing_type','')<>'auction' LIMIT 50 FOR UPDATE SKIP LOCKED");
    for(const row of rows.rows){
      if(row.instance_id){
        await client.query("UPDATE economy_item_instances SET market_listing_id=NULL WHERE instance_id=$1 AND market_listing_id=$2",[row.instance_id,row.listing_id]);
      } else if(row.metadata?.listing_type!=="tool_instance") {
        await addInventory(client,row.seller_id,row.item_key,Number(row.quantity));
      } else {
        console.warn("[MERCADO RPG] Herramienta eliminada mientras estaba anunciada; no se crea un objeto duplicado al caducar:",row.listing_id);
      }
      await client.query("UPDATE economy_market_listings SET status='expired' WHERE listing_id=$1",[row.listing_id]);
      await client.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'expired',$4,$5,$6::jsonb)",[row.listing_id,row.seller_id,row.item_key,Number(row.quantity),Number(row.quantity)*Number(row.unit_price),JSON.stringify({source:"automatic_expiry"})]);
    }
    await client.query("COMMIT");
  } catch(error) { await client.query("ROLLBACK").catch(()=>{}); throw error; }
  finally { client.release(); }
}

async function autocompleteMarketItems(interaction) {
  const focused=String(interaction.options.getFocused()||"").trim();
  try {
    const result=await pool.query(
      `SELECT i.item_key,i.name,COALESCE(inv.quantity,0) AS quantity
       FROM economy_items i JOIN economy_global_inventory inv ON inv.item_key=i.item_key AND inv.user_id=$1
       WHERE i.active=TRUE AND i.tradable=TRUE AND i.stackable=TRUE AND inv.quantity>0
         AND ($2='' OR i.name ILIKE $3 OR i.item_key ILIKE $3)
       ORDER BY i.name LIMIT 25`,
      [interaction.user.id,focused,"%"+focused+"%"]
    );
    await interaction.respond(result.rows.map(row=>({name:(row.name+" · "+row.quantity+" disponibles").slice(0,100),value:row.item_key})));
  } catch(error) { console.error("[MERCADO RPG] Autocomplete:",error); await interaction.respond([]); }
}

async function autocompleteMarketTools(interaction) {
  const focused=String(interaction.options.getFocused()||"").trim();
  try {
    const result=await pool.query(
      `SELECT ii.instance_id,ii.durability,ii.max_durability,ii.upgrade_level,i.name
       FROM economy_item_instances ii JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.user_id=$1 AND ii.market_listing_id IS NULL AND ii.equipped_slot IS NULL
         AND (ii.durability IS NULL OR ii.durability>0)
         AND i.active=TRUE AND i.tradable=TRUE AND i.stackable=FALSE AND i.item_type='tool'
         AND ($2='' OR i.name ILIKE $3 OR ii.instance_id::text ILIKE $3)
       ORDER BY i.name,ii.upgrade_level DESC LIMIT 25`,
      [interaction.user.id,focused,"%"+focused+"%"]
    );
    await interaction.respond(result.rows.map(row=>({name:(row.name+" · Nv."+row.upgrade_level+" · "+(row.durability===null?"sin desgaste":row.durability+"/"+row.max_durability)).slice(0,100),value:row.instance_id})));
  } catch(error) { console.error("[MERCADO RPG] Autocomplete herramientas:",error); await interaction.respond([]); }
}

async function browseMarket(interaction,filter) {
  const result=await pool.query(
    "SELECT l.listing_id,l.seller_id,l.item_key,l.quantity,l.unit_price,l.expires_at,l.instance_id,i.name,i.rarity,ii.durability,ii.max_durability,ii.upgrade_level,l.metadata->>'listing_type' AS listing_type,(SELECT MAX(b.amount) FROM economy_market_bids b WHERE b.listing_id=l.listing_id AND b.status='active') AS current_bid FROM economy_market_listings l JOIN economy_items i USING(item_key) LEFT JOIN economy_item_instances ii ON ii.instance_id=l.instance_id WHERE l.status='active' AND l.expires_at>NOW() AND i.active=TRUE AND (l.instance_id IS NOT NULL OR i.stackable=TRUE) AND ($1='' OR i.name ILIKE $2 OR i.item_key ILIKE $2) ORDER BY l.created_at DESC LIMIT 12",
    [filter,"%"+filter+"%"]);
  if(!result.rowCount){await replyEmbed(interaction, {content:"No hay anuncios activos que coincidan con tu búsqueda.",ephemeral:true});return;}
  const lines=result.rows.map(row=>{
    const auction=row.listing_type==="auction";
    const itemText=row.instance_id?" · Herramienta Nv."+row.upgrade_level+" · "+(row.durability===null?"sin desgaste":row.durability+"/"+row.max_durability):" · "+Number(row.quantity).toLocaleString("es-ES")+" uds.";
    const priceText=auction?" · SUBASTA · Inicial "+Number(row.unit_price).toLocaleString("es-ES")+" 🪙"+(row.current_bid?" · Puja actual "+Number(row.current_bid).toLocaleString("es-ES")+" 🪙":""):" · Precio "+Number(row.unit_price).toLocaleString("es-ES")+" 🪙"+(row.instance_id?" total":"/ud.");
    return "**"+row.name+"**"+itemText+priceText+"\nID: "+row.listing_id+" · Vendedor: <@"+row.seller_id+">";
  });
  const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("🛒 Mercado RPG").setDescription(lines.join("\n\n").slice(0,4000)).setFooter({text:"Las subastas se liquidan automáticamente al finalizar. Los anuncios normales caducados se liberan al procesar el mercado."});
  await replyEmbed(interaction, {embeds:[embed],ephemeral:true});
}
async function sellListing(interaction,settings) {
  const itemKey=interaction.options.getString("objeto",true);
  const quantity=interaction.options.getInteger("cantidad",true);
  const unitPrice=interaction.options.getInteger("precio",true);
  const cfg=settings.market;
  if(quantity>cfg.max_quantity||unitPrice<cfg.min_unit_price||unitPrice>cfg.max_unit_price){await replyEmbed(interaction, {content:"La cantidad o el precio están fuera de los límites configurados para este servidor.",ephemeral:true});return;}
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["market-listings:"+interaction.guildId+":"+interaction.user.id]);
    const stall=await getMarketStallBenefits(client,interaction.user.id,true);
    const maxListings=cfg.max_active_listings+stall.extraSlots;
    const feePercent=Math.max(0,cfg.listing_fee_percent-stall.feeDiscount);
    const count=await client.query("SELECT COUNT(*)::int AS total FROM economy_market_listings WHERE seller_id=$1 AND status='active' AND expires_at>NOW() AND metadata->>'guild_id'=$2",[interaction.user.id,interaction.guildId]);
    if(Number(count.rows[0].total)>=maxListings){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Has alcanzado el máximo de anuncios activos permitido.",ephemeral:true});return;}
    const item=await client.query("SELECT item_key,name FROM economy_items WHERE item_key=$1 AND active=TRUE AND tradable=TRUE AND stackable=TRUE FOR SHARE",[itemKey]);
    if(!item.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Este objeto no existe, no está activo o no se puede intercambiar.",ephemeral:true});return;}
    const inv=await client.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[interaction.user.id,itemKey]);
    if(!inv.rowCount||Number(inv.rows[0].quantity)<quantity){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes suficientes unidades en tu inventario global.",ephemeral:true});return;}
    await ensureWallet(client,interaction.user.id);
    const fee=Math.ceil(quantity*unitPrice*feePercent/100);
    if(fee>0){
      const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
      if(Number(wallet.rows[0].balance)<fee){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes monedas suficientes para pagar la comisión de publicación ("+fee+" 🪙).",ephemeral:true});return;}
      const next=Number(wallet.rows[0].balance)-fee;
      await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,next,fee]);
      await client.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_listing_fee',$4,$5,$6::jsonb)",[interaction.user.id,-fee,next,interaction.guildId,"market-fee:"+interaction.id,JSON.stringify({itemKey,quantity,unitPrice})]);
    }
    await client.query("UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",[interaction.user.id,itemKey,quantity]);
    await client.query("DELETE FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 AND quantity=0",[interaction.user.id,itemKey]);
    const listing=await client.query(
      `INSERT INTO economy_market_listings(seller_id,item_key,quantity,unit_price,expires_at,metadata)
       VALUES($1,$2,$3,$4,NOW()+($5::int*INTERVAL '1 hour'),$6::jsonb) RETURNING listing_id,expires_at`,
      [interaction.user.id,itemKey,quantity,unitPrice,cfg.listing_duration_hours,JSON.stringify({guild_id:interaction.guildId,sale_tax_percent:cfg.sale_tax_percent,original_quantity:quantity,stall_level:stall.level,stall_fee_discount:stall.feeDiscount,listing_fee_percent:feePercent})]
    );
    await client.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'listed',$4,$5,$6::jsonb)",[listing.rows[0].listing_id,interaction.user.id,itemKey,quantity,quantity*unitPrice,JSON.stringify({guild_id:interaction.guildId,unit_price:unitPrice})]);
    await client.query("COMMIT");
    await replyEmbed(interaction, {content:"✅ Anuncio publicado: **"+item.rows[0].name+"** ×"+quantity+" a "+unitPrice.toLocaleString("es-ES")+" 🪙 por unidad. ID: `"+listing.rows[0].listing_id+"`"+(fee?" · Comisión: "+fee+" 🪙.":"."),ephemeral:true});
  } catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("[MERCADO RPG] Error publicando:",error);await replyEmbed(interaction, {content:"No se pudo publicar el anuncio. Inténtalo de nuevo.",ephemeral:true}).catch(()=>{});}
  finally{client.release();}
}

async function sellToolListing(interaction,settings) {
  const instanceId=interaction.options.getString("herramienta",true);
  const price=interaction.options.getInteger("precio",true);
  const cfg=settings.market;
  if(price<cfg.min_unit_price||price>cfg.max_unit_price){await replyEmbed(interaction, {content:"El precio está fuera de los límites configurados para este servidor.",ephemeral:true});return;}
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["market-listings:"+interaction.guildId+":"+interaction.user.id]);
    const stall=await getMarketStallBenefits(client,interaction.user.id,true);
    const maxListings=cfg.max_active_listings+stall.extraSlots;
    const feePercent=Math.max(0,cfg.listing_fee_percent-stall.feeDiscount);
    const count=await client.query("SELECT COUNT(*)::int AS total FROM economy_market_listings WHERE seller_id=$1 AND status='active' AND expires_at>NOW() AND metadata->>'guild_id'=$2",[interaction.user.id,interaction.guildId]);
    if(Number(count.rows[0].total)>=maxListings){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Has alcanzado el máximo de anuncios activos permitido.",ephemeral:true});return;}
    const tool=await client.query(
      `SELECT ii.instance_id,ii.item_key,ii.durability,ii.max_durability,ii.upgrade_level,i.name
       FROM economy_item_instances ii JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.instance_id=$1 AND ii.user_id=$2 AND ii.market_listing_id IS NULL
         AND ii.equipped_slot IS NULL AND (ii.durability IS NULL OR ii.durability>0)
         AND i.active=TRUE AND i.tradable=TRUE AND i.stackable=FALSE AND i.item_type='tool'
       FOR UPDATE OF ii`
      ,[instanceId,interaction.user.id]
    );
    if(!tool.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"La herramienta no está disponible para vender: puede estar equipada, rota, reservada o no ser intercambiable.",ephemeral:true});return;}
    await ensureWallet(client,interaction.user.id);
    const fee=Math.ceil(price*feePercent/100);
    if(fee>0){
      const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
      if(Number(wallet.rows[0].balance)<fee){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes monedas suficientes para pagar la comisión de publicación ("+fee+" 🪙).",ephemeral:true});return;}
      const next=Number(wallet.rows[0].balance)-fee;
      await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,next,fee]);
      await client.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_listing_fee',$4,$5,$6::jsonb)",[interaction.user.id,-fee,next,interaction.guildId,"market-tool-fee:"+interaction.id,JSON.stringify({instanceId,price})]);
    }
    const listing=await client.query(
      `INSERT INTO economy_market_listings(seller_id,item_key,quantity,unit_price,expires_at,metadata,instance_id)
       VALUES($1,$2,1,$3,NOW()+($4::int*INTERVAL '1 hour'),$5::jsonb,$6) RETURNING listing_id,expires_at`,
      [interaction.user.id,tool.rows[0].item_key,price,cfg.listing_duration_hours,JSON.stringify({guild_id:interaction.guildId,sale_tax_percent:cfg.sale_tax_percent,listing_type:"tool_instance",durability:tool.rows[0].durability,max_durability:tool.rows[0].max_durability,upgrade_level:tool.rows[0].upgrade_level,stall_level:stall.level,stall_fee_discount:stall.feeDiscount,listing_fee_percent:feePercent}),instanceId]
    );
    await client.query("UPDATE economy_item_instances SET market_listing_id=$2 WHERE instance_id=$1",[instanceId,listing.rows[0].listing_id]);
    await client.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'listed',1,$4,$5::jsonb)",[listing.rows[0].listing_id,interaction.user.id,tool.rows[0].item_key,price,JSON.stringify({guild_id:interaction.guildId,listing_type:"tool_instance",instanceId})]);
    await client.query("COMMIT");
    await replyEmbed(interaction, {content:"✅ Herramienta publicada: **"+tool.rows[0].name+"** · Nv. "+tool.rows[0].upgrade_level+" · "+(tool.rows[0].durability===null?"sin desgaste":tool.rows[0].durability+"/"+tool.rows[0].max_durability)+" · Precio total: "+price.toLocaleString("es-ES")+" 🪙 · ID: `"+listing.rows[0].listing_id+"`",ephemeral:true});
  } catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("[MERCADO RPG] Error publicando herramienta:",error);await replyEmbed(interaction, {content:"No se pudo publicar la herramienta. Inténtalo de nuevo.",ephemeral:true}).catch(()=>{});}
  finally{client.release();}
}

async function buyListing(interaction) {
  const listingId=interaction.options.getString("anuncio",true);
  const quantity=interaction.options.getInteger("cantidad",true);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const listing=await client.query(
      `SELECT l.*,i.name,i.active AS item_active,i.tradable,i.stackable,
              ii.durability AS instance_durability,ii.max_durability AS instance_max_durability,ii.upgrade_level AS instance_upgrade_level
       FROM economy_market_listings l JOIN economy_items i USING(item_key)
       LEFT JOIN economy_item_instances ii ON ii.instance_id=l.instance_id
       WHERE l.listing_id=$1 FOR UPDATE OF l`,[listingId]
    );
    if(!listing.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No encuentro ese anuncio.",ephemeral:true});return;}
    const row=listing.rows[0];
    if(row.metadata?.listing_type==="auction"){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Este anuncio es una subasta. Utiliza /market bid para pujar.",ephemeral:true});return;}
    if(row.status!=="active"||new Date(row.expires_at)<=new Date()||!row.item_active||!row.tradable||(!row.instance_id&&!row.stackable)||(row.instance_id&&row.stackable)){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Este anuncio ya no está disponible.",ephemeral:true});return;}
    if(row.seller_id===interaction.user.id){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No puedes comprar tu propio anuncio.",ephemeral:true});return;}
    if(row.instance_id&&quantity!==1){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Las herramientas individuales se compran de una en una.",ephemeral:true});return;}
    const available=Number(row.quantity);
    if(quantity>available){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Solo quedan "+available+" unidades en ese anuncio.",ephemeral:true});return;}
    const unitPrice=Number(row.unit_price),total=unitPrice*quantity;
    if(!Number.isSafeInteger(total)||total<=0){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"El importe del anuncio no es válido.",ephemeral:true});return;}
    const taxPercent=Math.max(0,Math.min(25,Number(row.metadata?.sale_tax_percent??5)));
    const tax=Math.floor(total*taxPercent/100),sellerNet=total-tax;
    const ids=[interaction.user.id,row.seller_id].sort();
    for(const id of ids) await ensureWallet(client,id);
    const wallets=await client.query("SELECT user_id,balance FROM economy_global_wallets WHERE user_id=ANY($1::varchar[]) ORDER BY user_id FOR UPDATE",[ids]);
    const balances=new Map(wallets.rows.map(w=>[w.user_id,Number(w.balance)]));
    if(balances.get(interaction.user.id)<total){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes suficientes monedas en tu monedero global.",ephemeral:true});return;}
    const buyerNext=balances.get(interaction.user.id)-total,sellerNext=balances.get(row.seller_id)+sellerNet;
    if(!Number.isSafeInteger(sellerNext)){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"La operación supera el límite de saldo permitido.",ephemeral:true});return;}
    await client.query("UPDATE economy_global_wallets SET balance=CASE WHEN user_id=$1 THEN $2 ELSE $3 END,lifetime_spent=lifetime_spent+CASE WHEN user_id=$1 THEN $4 ELSE 0 END,lifetime_earned=lifetime_earned+CASE WHEN user_id=$5 THEN $6 ELSE 0 END,updated_at=NOW() WHERE user_id=ANY($7::varchar[])",[interaction.user.id,buyerNext,sellerNext,total,row.seller_id,sellerNet,ids]);
    await client.query(
      `INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata)
       VALUES($1,$2,$3,'market_purchase',$5,$6,$7::jsonb),($4,$8,$9,'market_sale',$5,$10,$7::jsonb)`,
      [interaction.user.id,-total,buyerNext,row.seller_id,interaction.guildId,"market-buy:"+interaction.id,JSON.stringify({listingId,itemKey:row.item_key,quantity,tax}),sellerNet,sellerNext,"market-sale:"+interaction.id]
    );
    if(row.instance_id){
      const moved=await client.query("UPDATE economy_item_instances SET user_id=$2,market_listing_id=NULL,equipped_slot=NULL WHERE instance_id=$1 AND market_listing_id=$3 AND user_id=$4 RETURNING instance_id",[row.instance_id,interaction.user.id,listingId,row.seller_id]);
      if(!moved.rowCount) throw new Error("La instancia anunciada ya no está reservada por este anuncio.");
    } else {
      await addInventory(client,interaction.user.id,row.item_key,quantity);
    }
    const remaining=available-quantity;
    await client.query("UPDATE economy_market_listings SET quantity=$2,status=$3 WHERE listing_id=$1",[listingId,remaining,remaining===0?"sold":"active"]);
    await client.query("INSERT INTO economy_market_history(listing_id,actor_id,counterparty_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,$4,'purchased',$5,$6,$7::jsonb)",[listingId,interaction.user.id,row.seller_id,row.item_key,quantity,total,JSON.stringify({unit_price:unitPrice,tax})]);
    await client.query("COMMIT");
    await Promise.all([interaction.user.id,row.seller_id].map(userId=>recordRpgMissionProgress({userId,type:"trading"}).catch(error=>console.error("[MISIONES RPG] No se pudo registrar el comercio:",error))));
    await replyEmbed(interaction, {content:"✅ Has comprado **"+row.name+"** ×"+quantity+" por "+total.toLocaleString("es-ES")+" 🪙. Impuesto de mercado: "+tax.toLocaleString("es-ES")+" 🪙.",ephemeral:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("[MERCADO RPG] Error comprando:",error);await replyEmbed(interaction, {content:"No se pudo completar la compra. Inténtalo de nuevo.",ephemeral:true}).catch(()=>{});}
  finally{client.release();}
}

async function cancelListing(interaction) {
  const id=interaction.options.getString("anuncio",true),client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query("SELECT * FROM economy_market_listings WHERE listing_id=$1 FOR UPDATE",[id]);
    if(!result.rowCount||result.rows[0].seller_id!==interaction.user.id||result.rows[0].status!=="active"){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No existe un anuncio activo tuyo con ese ID.",ephemeral:true});return;}
    const row=result.rows[0];
    if(row.metadata?.listing_type==="auction"){
      const bids=await client.query("SELECT bid_id FROM economy_market_bids WHERE listing_id=$1 AND status='active' FOR UPDATE",[id]);
      if(bids.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"No puedes cancelar una subasta que ya tiene pujas activas.",ephemeral:true});return;}
    }
    if(row.instance_id){
      const released=await client.query("UPDATE economy_item_instances SET market_listing_id=NULL WHERE instance_id=$1 AND market_listing_id=$2 AND user_id=$3 RETURNING instance_id",[row.instance_id,id,row.seller_id]);
      if(!released.rowCount) throw new Error("No se pudo liberar la herramienta reservada.");
    } else if(row.metadata?.listing_type!=="tool_instance" && row.metadata?.auction_item_type!=="tool_instance") {
      await addInventory(client,row.seller_id,row.item_key,Number(row.quantity));
    } else {
      console.warn("[MERCADO RPG] Herramienta eliminada mientras estaba anunciada; se cancela sin crear un objeto duplicado:",id);
    }
    await client.query("UPDATE economy_market_listings SET status='cancelled' WHERE listing_id=$1",[id]);
    await client.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'cancelled',$4,$5,$6::jsonb)",[id,interaction.user.id,row.item_key,Number(row.quantity),Number(row.quantity)*Number(row.unit_price),JSON.stringify({returned_to_inventory:true})]);
    await client.query("COMMIT");
    await replyEmbed(interaction, {content:row.instance_id?"Anuncio retirado. Tu herramienta ha vuelto a estar disponible con su durabilidad y mejoras intactas.":"Anuncio retirado. Has recuperado "+Number(row.quantity)+" unidades en tu inventario global.",ephemeral:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("[MERCADO RPG] Error cancelando:",error);await replyEmbed(interaction, {content:"No se pudo retirar el anuncio.",ephemeral:true}).catch(()=>{});}
  finally{client.release();}
}


async function createAuction(interaction,settings,isTool=false) {
  const cfg=settings.market;
  if(!cfg.allow_auctions){await replyEmbed(interaction, {content:"Las subastas están desactivadas en NEXUS CONTROL.",ephemeral:true});return;}
  const itemKey=isTool?null:interaction.options.getString("objeto",true);
  const instanceId=isTool?interaction.options.getString("herramienta",true):null;
  const quantity=isTool?1:interaction.options.getInteger("cantidad",true);
  const start=interaction.options.getInteger("precio_inicial",true);
  if(quantity>cfg.max_quantity||start<cfg.min_unit_price||start>cfg.max_unit_price){await replyEmbed(interaction, {content:"La cantidad o la puja inicial están fuera de los límites configurados.",ephemeral:true});return;}
  const db=await pool.connect();
  try{
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["market-listings:"+interaction.guildId+":"+interaction.user.id]);
    const stall=await getMarketStallBenefits(db,interaction.user.id,true);
    const maxListings=cfg.max_active_listings+stall.extraSlots;
    const feePercent=Math.max(0,cfg.listing_fee_percent-stall.feeDiscount);
    const count=await db.query("SELECT COUNT(*)::int AS total FROM economy_market_listings WHERE seller_id=$1 AND status='active' AND expires_at>NOW() AND metadata->>'guild_id'=$2",[interaction.user.id,interaction.guildId]);
    if(Number(count.rows[0].total)>=maxListings){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"Has alcanzado el máximo de anuncios activos permitido.",ephemeral:true});return;}
    let item;
    if(isTool){
      const q=await db.query("SELECT ii.item_key,ii.upgrade_level,i.name FROM economy_item_instances ii JOIN economy_items i USING(item_key) WHERE ii.instance_id=$1 AND ii.user_id=$2 AND ii.market_listing_id IS NULL AND ii.equipped_slot IS NULL AND (ii.durability IS NULL OR ii.durability>0) AND i.active=TRUE AND i.tradable=TRUE AND i.item_type='tool' FOR UPDATE OF ii",[instanceId,interaction.user.id]);
      if(!q.rowCount){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"La herramienta no está disponible.",ephemeral:true});return;}
      item=q.rows[0];
    }else{
      const q=await db.query("SELECT item_key,name FROM economy_items WHERE item_key=$1 AND active=TRUE AND tradable=TRUE AND stackable=TRUE FOR SHARE",[itemKey]);
      if(!q.rowCount){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"Ese objeto no se puede subastar.",ephemeral:true});return;}
      item=q.rows[0];
      const inv=await db.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[interaction.user.id,itemKey]);
      if(!inv.rowCount||Number(inv.rows[0].quantity)<quantity){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes suficientes unidades.",ephemeral:true});return;}
    }
    await ensureWallet(db,interaction.user.id);
    const fee=Math.ceil(start*feePercent/100);
    if(fee){
      const w=await db.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
      if(Number(w.rows[0].balance)<fee){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes saldo para la comisión de publicación.",ephemeral:true});return;}
      const next=Number(w.rows[0].balance)-fee;
      await db.query("UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3 WHERE user_id=$1",[interaction.user.id,next,fee]);
      await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_listing_fee',$4,$5,$6::jsonb)",[interaction.user.id,-fee,next,interaction.guildId,"market-auction-fee:"+interaction.id,JSON.stringify({start,quantity})]);
    }
    if(!isTool){
      await db.query("UPDATE economy_global_inventory SET quantity=quantity-$3 WHERE user_id=$1 AND item_key=$2",[interaction.user.id,itemKey,quantity]);
      await db.query("DELETE FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 AND quantity=0",[interaction.user.id,itemKey]);
    }
    const meta={guild_id:interaction.guildId,sale_tax_percent:cfg.sale_tax_percent,listing_type:"auction",auction_item_type:isTool?"tool_instance":"stackable",auction_min_increment:cfg.auction_min_increment,stall_level:stall.level,stall_fee_discount:stall.feeDiscount,listing_fee_percent:feePercent};
    const listing=await db.query("INSERT INTO economy_market_listings(seller_id,item_key,quantity,unit_price,expires_at,metadata,instance_id) VALUES($1,$2,$3,$4,NOW()+($5::int*INTERVAL '1 hour'),$6::jsonb,$7) RETURNING listing_id",[interaction.user.id,item.item_key,quantity,start,cfg.auction_duration_hours,JSON.stringify(meta),instanceId]);
    if(isTool)await db.query("UPDATE economy_item_instances SET market_listing_id=$2 WHERE instance_id=$1",[instanceId,listing.rows[0].listing_id]);
    await db.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'listed',$4,$5,$6::jsonb)",[listing.rows[0].listing_id,interaction.user.id,item.item_key,quantity,start,JSON.stringify({auction:true})]);
    await db.query("COMMIT");
    await replyEmbed(interaction, {content:"Subasta publicada: "+item.name+" · cantidad "+quantity+" · puja inicial "+start+" monedas · duración "+cfg.auction_duration_hours+" h · ID "+listing.rows[0].listing_id,ephemeral:true});
  }catch(e){await db.query("ROLLBACK").catch(()=>{});console.error("[MERCADO] Error creando subasta",e);await replyEmbed(interaction, {content:"No se pudo crear la subasta.",ephemeral:true}).catch(()=>{});}
  finally{db.release();}
}


async function placeAuctionBid(interaction) {
  const listingId=interaction.options.getString("anuncio",true),amount=interaction.options.getInteger("cantidad",true),db=await pool.connect();
  try{
    await db.query("BEGIN");
    const q=await db.query("SELECT * FROM economy_market_listings WHERE listing_id=$1 FOR UPDATE",[listingId]);
    if(!q.rowCount){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"No encuentro esa subasta.",ephemeral:true});return;}
    const listing=q.rows[0];
    if(listing.status!=="active"||new Date(listing.expires_at)<=new Date()||listing.metadata?.listing_type!=="auction"){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"La subasta no está activa.",ephemeral:true});return;}
    if(listing.seller_id===interaction.user.id){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"No puedes pujar por tu propia subasta.",ephemeral:true});return;}
    const current=await db.query("SELECT bid_id,bidder_id,amount FROM economy_market_bids WHERE listing_id=$1 AND status='active' FOR UPDATE",[listingId]);
    if(current.rowCount&&current.rows[0].bidder_id===interaction.user.id){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"Ya tienes la puja más alta.",ephemeral:true});return;}
    const minimum=current.rowCount?Number(current.rows[0].amount)+Number(listing.metadata.auction_min_increment||1):Number(listing.unit_price);
    if(!Number.isSafeInteger(amount)||amount<minimum||amount>1000000000){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"La puja mínima es "+minimum.toLocaleString("es-ES")+" monedas.",ephemeral:true});return;}
    const ids=[...new Set([interaction.user.id,...(current.rowCount?[current.rows[0].bidder_id]:[])])].sort();
    for(const id of ids)await ensureWallet(db,id);
    const wallets=await db.query("SELECT user_id,balance FROM economy_global_wallets WHERE user_id=ANY($1::varchar[]) ORDER BY user_id FOR UPDATE",[ids]);
    const balances=new Map(wallets.rows.map(x=>[x.user_id,Number(x.balance)]));
    if((balances.get(interaction.user.id)||0)<amount){await db.query("ROLLBACK");await replyEmbed(interaction, {content:"No tienes monedas suficientes para reservar esa puja.",ephemeral:true});return;}
    const next=balances.get(interaction.user.id)-amount;
    await db.query("UPDATE economy_global_wallets SET balance=$2,updated_at=NOW() WHERE user_id=$1",[interaction.user.id,next]);
    await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_bid_escrow',$4,$5,$6::jsonb)",[interaction.user.id,-amount,next,interaction.guildId,"market-bid:"+interaction.id,JSON.stringify({listingId})]);
    if(current.rowCount){
      const old=current.rows[0],refund=Number(old.amount),refunded=balances.get(old.bidder_id)+refund;
      await db.query("UPDATE economy_global_wallets SET balance=$2,updated_at=NOW() WHERE user_id=$1",[old.bidder_id,refunded]);
      await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_bid_refund',$4,$5,$6::jsonb)",[old.bidder_id,refund,refunded,interaction.guildId,"market-outbid:"+interaction.id,JSON.stringify({listingId})]);
      await db.query("UPDATE economy_market_bids SET status='outbid' WHERE bid_id=$1",[old.bid_id]);
    }
    await db.query("INSERT INTO economy_market_bids(listing_id,bidder_id,amount,status) VALUES($1,$2,$3,'active')",[listingId,interaction.user.id,amount]);
    await db.query("COMMIT");
    await replyEmbed(interaction, {content:"Tu puja de "+amount.toLocaleString("es-ES")+" monedas está reservada. Si te superan, recibirás el reembolso automáticamente.",ephemeral:true});
  }catch(e){await db.query("ROLLBACK").catch(()=>{});console.error("[MERCADO · PUJAS]",e);await replyEmbed(interaction, {content:"No se pudo registrar la puja.",ephemeral:true}).catch(()=>{});}
  finally{db.release();}
}

async function settleExpiredAuction(listingId) {
  const db=await pool.connect();
  let missionUsers=[];
  try{
    await db.query("BEGIN");
    const q=await db.query("SELECT * FROM economy_market_listings WHERE listing_id=$1 FOR UPDATE",[listingId]);
    if(!q.rowCount){await db.query("ROLLBACK");return;}
    const listing=q.rows[0];
    if(listing.status!=="active"||new Date(listing.expires_at)>new Date()||listing.metadata?.listing_type!=="auction"){await db.query("ROLLBACK");return;}
    const bid=await db.query("SELECT bid_id,bidder_id,amount FROM economy_market_bids WHERE listing_id=$1 AND status='active' FOR UPDATE",[listingId]);
    if(!bid.rowCount){
      if(listing.instance_id)await db.query("UPDATE economy_item_instances SET market_listing_id=NULL WHERE instance_id=$1 AND market_listing_id=$2 AND user_id=$3",[listing.instance_id,listingId,listing.seller_id]);
      else if(listing.metadata?.auction_item_type==="stackable")await addInventory(db,listing.seller_id,listing.item_key,Number(listing.quantity));
      await db.query("UPDATE economy_market_listings SET status='expired' WHERE listing_id=$1",[listingId]);
      await db.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'expired',$4,$5,$6::jsonb)",[listingId,listing.seller_id,listing.item_key,Number(listing.quantity),Number(listing.unit_price),JSON.stringify({auction:true,no_bids:true})]);
    }else{
      const winner=bid.rows[0];
      let moved=false;
      if(listing.instance_id){
        const result=await db.query("UPDATE economy_item_instances SET user_id=$2,market_listing_id=NULL,equipped_slot=NULL WHERE instance_id=$1 AND market_listing_id=$3 AND user_id=$4 RETURNING instance_id",[listing.instance_id,winner.bidder_id,listingId,listing.seller_id]);
        moved=result.rowCount>0;
      }else if(listing.metadata?.auction_item_type==="stackable"){
        await addInventory(db,winner.bidder_id,listing.item_key,Number(listing.quantity));moved=true;
      }
      if(!moved){
        await ensureWallet(db,winner.bidder_id);
        const w=await db.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[winner.bidder_id]);
        const refund=Number(winner.amount),next=Number(w.rows[0].balance)+refund;
        if(!Number.isSafeInteger(next))throw new Error("Reembolso fuera de rango.");
        await db.query("UPDATE economy_global_wallets SET balance=$2 WHERE user_id=$1",[winner.bidder_id,next]);
        await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_bid_refund',$4,$5,$6::jsonb)",[winner.bidder_id,refund,next,listing.metadata.guild_id||null,"market-auction-refund:"+listingId,JSON.stringify({listingId,reason:"item_unavailable"})]);
        await db.query("UPDATE economy_market_bids SET status='refunded' WHERE bid_id=$1",[winner.bid_id]);
        await db.query("UPDATE economy_market_listings SET status='expired' WHERE listing_id=$1",[listingId]);
        await db.query("INSERT INTO economy_market_history(listing_id,actor_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,'expired',$4,$5,$6::jsonb)",[listingId,listing.seller_id,listing.item_key,Number(listing.quantity),Number(listing.unit_price),JSON.stringify({auction:true,reason:"item_unavailable"})]);
      }else{
        const amount=Number(winner.amount),tax=Math.floor(amount*Math.max(0,Math.min(25,Number(listing.metadata.sale_tax_percent??5)))/100),net=amount-tax;
        await ensureWallet(db,listing.seller_id);
        const w=await db.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[listing.seller_id]);
        const next=Number(w.rows[0].balance)+net;
        if(!Number.isSafeInteger(next))throw new Error("Saldo del vendedor fuera de rango.");
        await db.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3 WHERE user_id=$1",[listing.seller_id,next,net]);
        await db.query("UPDATE economy_global_wallets SET lifetime_spent=lifetime_spent+$2 WHERE user_id=$1",[winner.bidder_id,amount]);
        await db.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'market_auction_sale',$4,$5,$6::jsonb)",[listing.seller_id,net,next,listing.metadata.guild_id||null,"market-auction-sale:"+listingId,JSON.stringify({listingId,bidderId:winner.bidder_id,amount,tax})]);
        await db.query("UPDATE economy_market_bids SET status='accepted' WHERE bid_id=$1",[winner.bid_id]);
        await db.query("UPDATE economy_market_listings SET quantity=0,status='sold' WHERE listing_id=$1",[listingId]);
        await db.query("INSERT INTO economy_market_history(listing_id,actor_id,counterparty_id,item_key,event_type,quantity,total_price,metadata) VALUES($1,$2,$3,$4,'purchased',$5,$6,$7::jsonb)",[listingId,winner.bidder_id,listing.seller_id,listing.item_key,Number(listing.quantity),amount,JSON.stringify({auction:true,tax})]);
        missionUsers=[winner.bidder_id,listing.seller_id];
      }
    }
    await db.query("COMMIT");
  }catch(e){await db.query("ROLLBACK").catch(()=>{});console.error("[MERCADO · CIERRE SUBASTA]",listingId,e);}
  finally{db.release();}
  for(const userId of missionUsers)await recordRpgMissionProgress({userId,type:"trading"}).catch(e=>console.error("[MISIONES RPG]",e));
}

export async function processExpiredMarketAuctions() {
  const rows=await pool.query("SELECT listing_id FROM economy_market_listings WHERE status='active' AND expires_at<=NOW() AND metadata->>'listing_type'='auction' ORDER BY expires_at ASC LIMIT 50");
  for(const row of rows.rows)await settleExpiredAuction(row.listing_id);
}

async function marketHistory(interaction) {
  const result=await pool.query("SELECT h.event_type,h.quantity,h.total_price,h.created_at,h.actor_id,h.counterparty_id,i.name FROM economy_market_history h JOIN economy_items i ON i.item_key=h.item_key WHERE h.actor_id=$1 OR h.counterparty_id=$1 ORDER BY h.created_at DESC LIMIT 15",[interaction.user.id]);
  if(!result.rowCount){await replyEmbed(interaction, {content:"Todavía no tienes operaciones en el historial del mercado.",ephemeral:true});return;}
  const lines=result.rows.map(row=>{
    let label={listed:"Publicaste",purchased:row.actor_id===interaction.user.id?"Compraste":"Vendiste",cancelled:"Retiraste",expired:"Caducó"}[row.event_type]||row.event_type;
    return label+" **"+row.name+"** ×"+Number(row.quantity).toLocaleString("es-ES")+" · "+Number(row.total_price).toLocaleString("es-ES")+" monedas"+(row.counterparty_id?" · <@"+(row.actor_id===interaction.user.id?row.counterparty_id:row.actor_id)+">":"")+" · <t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":R>";
  });
  await replyEmbed(interaction, {content:("Historial reciente del Mercado RPG\n"+lines.join("\n")).slice(0,1850),ephemeral:true});
}
async function myListings(interaction) {
  const result=await pool.query("SELECT l.listing_id,l.quantity,l.unit_price,l.instance_id,i.name,l.expires_at,ii.durability,ii.max_durability,ii.upgrade_level,l.metadata->>'listing_type' AS listing_type,(SELECT MAX(b.amount) FROM economy_market_bids b WHERE b.listing_id=l.listing_id AND b.status='active') AS current_bid FROM economy_market_listings l JOIN economy_items i USING(item_key) LEFT JOIN economy_item_instances ii ON ii.instance_id=l.instance_id WHERE l.seller_id=$1 AND l.status='active' AND l.expires_at>NOW() ORDER BY l.created_at DESC LIMIT 20",[interaction.user.id]);
  if(!result.rowCount){await replyEmbed(interaction, {content:"No tienes anuncios activos.",ephemeral:true});return;}
  const lines=result.rows.map(r=>"**"+r.name+"**"+(r.instance_id?" · Herramienta Nv."+r.upgrade_level+" · "+(r.durability===null?"sin desgaste":r.durability+"/"+r.max_durability):" ×"+r.quantity)+(r.listing_type==="auction"?" · SUBASTA · Puja actual "+Number(r.current_bid||r.unit_price).toLocaleString("es-ES")+" 🪙":" · "+Number(r.unit_price).toLocaleString("es-ES")+" 🪙")+(r.instance_id?" total":" /ud.")+" · ID: "+r.listing_id);
  await replyEmbed(interaction, {content:("**Tus anuncios activos**\n"+lines.join("\n")).slice(0,1850),ephemeral:true});
}
export async function handleEconomyRpgMarketInteraction(interaction) {
  if(interaction.isAutocomplete()){
    if(interaction.commandName==="market"&&["sell","auction"].includes(interaction.options.getSubcommand(false))) await autocompleteMarketItems(interaction);
    if(interaction.commandName==="market"&&["selltool","auctiontool"].includes(interaction.options.getSubcommand(false))) await autocompleteMarketTools(interaction);
    return;
  }
  if(!interaction.isChatInputCommand()||interaction.commandName!=="market") return;
  if(!interaction.guildId){await replyEmbed(interaction, {content:"El mercado RPG solo está disponible dentro de un servidor.",ephemeral:true});return;}
  try{
    const settings=await getMarketSettings(interaction.guildId);
    if(!settings.enabled){await replyEmbed(interaction, {content:"El mercado RPG está desactivado en este servidor.",ephemeral:true});return;}
    await processExpiredMarketAuctions();
    await expireListings();
    const sub=interaction.options.getSubcommand();
    if(sub==="browse") await browseMarket(interaction,interaction.options.getString("buscar")||"");
    else if(sub==="sell") await sellListing(interaction,settings);
    else if(sub==="selltool") await sellToolListing(interaction,settings);
    else if(sub==="auction") await createAuction(interaction,settings,false);
    else if(sub==="auctiontool") await createAuction(interaction,settings,true);
    else if(sub==="bid") await placeAuctionBid(interaction);
    else if(sub==="buy") await buyListing(interaction);
    else if(sub==="cancel") await cancelListing(interaction);
    else if(sub==="mine") await myListings(interaction);
    else if(sub==="history") await marketHistory(interaction);
  }catch(error){console.error("[MERCADO RPG] Error:",error);if(!interaction.replied&&!interaction.deferred) await replyEmbed(interaction, {content:"Ha ocurrido un error al consultar el mercado.",ephemeral:true}).catch(()=>{});}
}

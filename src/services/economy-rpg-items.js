import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

export const economyRpgItemsCommandDefinitions = [
  new SlashCommandBuilder().setName("item").setDescription("Gestiona y comparte tus objetos RPG.")
    .addSubcommand(s=>s.setName("use").setDescription("Usa un consumible de tu inventario.")
      .addStringOption(o=>o.setName("objeto").setDescription("Consumible que quieres utilizar.").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s=>s.setName("gift").setDescription("Regala objetos apilables a otro jugador.")
      .addUserOption(o=>o.setName("usuario").setDescription("Destinatario.").setRequired(true))
      .addStringOption(o=>o.setName("objeto").setDescription("Objeto que quieres regalar.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad.").setRequired(true).setMinValue(1).setMaxValue(100000)))
    .addSubcommand(s=>s.setName("gifttool").setDescription("Regala una herramienta individual conservando sus mejoras.")
      .addUserOption(o=>o.setName("usuario").setDescription("Destinatario.").setRequired(true))
      .addStringOption(o=>o.setName("herramienta").setDescription("Herramienta individual.").setRequired(true).setAutocomplete(true)))
    .toJSON(),
  new SlashCommandBuilder().setName("chest").setDescription("Guarda y recupera objetos de tu cofre personal global.")
    .addSubcommand(s=>s.setName("view").setDescription("Consulta el contenido de tu cofre."))
    .addSubcommand(s=>s.setName("deposit").setDescription("Guarda objetos apilables.")
      .addStringOption(o=>o.setName("objeto").setDescription("Objeto que quieres guardar.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad.").setRequired(true).setMinValue(1).setMaxValue(100000)))
    .addSubcommand(s=>s.setName("withdraw").setDescription("Retira objetos de tu cofre.")
      .addStringOption(o=>o.setName("objeto").setDescription("Objeto que quieres retirar.").setRequired(true).setAutocomplete(true))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad.").setRequired(true).setMinValue(1).setMaxValue(100000)))
    .toJSON()
];

async function ensureProfile(c,id) {
  await c.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[id]);
}
async function lockProfiles(c,ids) {
  for(const id of [...new Set(ids)].sort()) await ensureProfile(c,id);
  await c.query("SELECT user_id FROM economy_profiles WHERE user_id=ANY($1::varchar[]) ORDER BY user_id FOR UPDATE",[...new Set(ids)].sort());
}
async function autocompleteInventory(interaction,mode="inventory") {
  const focused=String(interaction.options.getFocused()||"").trim();
  const sql=mode==="chest"
    ? `SELECT i.item_key,i.name,c.quantity FROM economy_personal_chest_items c JOIN economy_items i USING(item_key)
       WHERE c.user_id=$1 AND c.quantity>0 AND i.active=TRUE AND ($2='' OR i.name ILIKE $3 OR i.item_key ILIKE $3)
       ORDER BY i.name LIMIT 25`
    : `SELECT i.item_key,i.name,v.quantity FROM economy_global_inventory v JOIN economy_items i USING(item_key)
       WHERE v.user_id=$1 AND v.quantity>0 AND i.active=TRUE AND i.stackable=TRUE
         AND i.item_type NOT IN ('egg','pet','tool') AND ($2='' OR i.name ILIKE $3 OR i.item_key ILIKE $3)
         AND ($4='all' OR i.item_type='consumable')
       ORDER BY i.name LIMIT 25`;
  const params=mode==="chest"?[interaction.user.id,focused,"%"+focused+"%"]:[interaction.user.id,focused,"%"+focused+"%",mode==="use"?"consumables":"all"];
  const r=await pool.query(sql,params);
}
async function autocompleteTools(interaction) {
  const focused=String(interaction.options.getFocused()||"").trim();
  const r=await pool.query(
    `SELECT ii.instance_id,i.name,ii.upgrade_level,ii.durability,ii.max_durability
     FROM economy_item_instances ii JOIN economy_items i USING(item_key)
     WHERE ii.user_id=$1 AND ii.market_listing_id IS NULL AND ii.equipped_slot IS NULL
       AND i.active=TRUE AND i.tradable=TRUE AND i.item_type='tool'
       AND ($2='' OR i.name ILIKE $3 OR ii.instance_id::text ILIKE $3)
     ORDER BY i.name,ii.upgrade_level DESC LIMIT 25`,
    [interaction.user.id,focused,"%"+focused+"%"]);
  await interaction.respond(r.rows.map(x=>({name:(x.name+" · Nv."+x.upgrade_level+" · "+(x.durability===null?"sin desgaste":x.durability+"/"+x.max_durability)).slice(0,100),value:x.instance_id})));
}
async function useItem(interaction) {
  const key=interaction.options.getString("objeto",true),userId=interaction.user.id,c=await pool.connect();
  let effect,itemName;
  try {
    await c.query("BEGIN");await lockProfiles(c,[userId]);
    const item=await c.query("SELECT name,item_type,metadata FROM economy_items WHERE item_key=$1 AND active=TRUE FOR SHARE",[key]);
    if(!item.rowCount||item.rows[0].item_type!=="consumable"){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Ese objeto no es un consumible utilizable.",ephemeral:true});}
    itemName=item.rows[0].name;effect=item.rows[0].metadata?.use_effect;
    if(!effect||!["restore_energy","grant_xp"].includes(effect.type)||!Number.isSafeInteger(Number(effect.amount))||Number(effect.amount)<1||Number(effect.amount)>10000){
      await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Este consumible no tiene un efecto de uso configurado. No se ha consumido.",ephemeral:true});
    }
    const inv=await c.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[userId,key]);
    if(!inv.rowCount||Number(inv.rows[0].quantity)<1){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No tienes ese objeto en tu inventario.",ephemeral:true});}
    if(effect.type==="restore_energy"){
      const p=await c.query("SELECT energy,max_energy FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
      const next=Math.min(Number(p.rows[0].max_energy),Number(p.rows[0].energy)+Number(effect.amount));
      if(next===Number(p.rows[0].energy)){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu energía ya está al máximo. Guarda el consumible para más tarde.",ephemeral:true});}
      await c.query("UPDATE economy_profiles SET energy=$2,energy_updated_at=NOW(),updated_at=NOW() WHERE user_id=$1",[userId,next]);
    } else {
      await c.query("UPDATE economy_profiles SET xp=xp+$2,level=GREATEST(1,FLOOR(SQRT((xp+$2)::numeric/100)::numeric)::integer+1),updated_at=NOW() WHERE user_id=$1",[userId,Number(effect.amount)]);
    }
    await c.query("UPDATE economy_global_inventory SET quantity=quantity-1,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",[userId,key]);
    await c.query("DELETE FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 AND quantity=0",[userId,key]);
    await c.query("INSERT INTO economy_item_action_log(interaction_id,user_id,item_key,action_key) VALUES($1,$2,$3,'use')",[interaction.id,userId,key]);
    await c.query("COMMIT");
  } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
  await replyEmbed(interaction, {content:"✨ Has utilizado **"+itemName+"**. Efecto: "+(effect.type==="restore_energy"?"+"+effect.amount+" de energía.":"+"+effect.amount+" XP."),ephemeral:true});
}
async function giftItem(interaction) {
  const recipient=interaction.options.getUser("usuario",true),key=interaction.options.getString("objeto",true),qty=interaction.options.getInteger("cantidad",true),sender=interaction.user.id;
  if(recipient.bot||recipient.id===sender)return replyEmbed(interaction, {content:"El destinatario debe ser otra persona, no un bot ni tú mismo.",ephemeral:true});
  const c=await pool.connect();
  try{
    await c.query("BEGIN");await lockProfiles(c,[sender,recipient.id]);
    const item=await c.query("SELECT name,stackable,tradable,active,item_type,max_stack FROM economy_items WHERE item_key=$1 FOR SHARE",[key]);
    if(!item.rowCount||!item.rows[0].active||!item.rows[0].stackable||!item.rows[0].tradable||["egg","pet","tool"].includes(item.rows[0].item_type)){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Ese objeto no se puede regalar mediante este comando.",ephemeral:true});}
    const rows=await c.query("SELECT user_id,quantity FROM economy_global_inventory WHERE user_id=ANY($1::varchar[]) AND item_key=$2 ORDER BY user_id FOR UPDATE",[[sender,recipient.id].sort(),key]);
    const senderQty=Number(rows.rows.find(x=>x.user_id===sender)?.quantity||0),receiverQty=Number(rows.rows.find(x=>x.user_id===recipient.id)?.quantity||0);
    if(senderQty<qty){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No tienes suficientes unidades para regalar.",ephemeral:true});}
    if(receiverQty+qty>Number(item.rows[0].max_stack)){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"El destinatario no tiene espacio en esa pila. Puede guardarlo en su cofre.",ephemeral:true});}
    await c.query("UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",[sender,key,qty]);
    await c.query("DELETE FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 AND quantity=0",[sender,key]);
    await c.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[recipient.id,key,qty]);
    await c.query("INSERT INTO economy_item_action_log(interaction_id,user_id,target_user_id,item_key,action_key,quantity) VALUES($1,$2,$3,$4,'gift',$5)",[interaction.id,sender,recipient.id,key,qty]);
    await c.query("COMMIT");
    await replyEmbed(interaction, {content:"🎁 Has regalado **"+qty+" × "+item.rows[0].name+"** a "+recipient.toString()+".",allowedMentions:{users:[recipient.id]}});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function giftTool(interaction) {
  const recipient=interaction.options.getUser("usuario",true),instanceId=interaction.options.getString("herramienta",true),sender=interaction.user.id;
  if(recipient.bot||recipient.id===sender)return replyEmbed(interaction, {content:"El destinatario debe ser otra persona, no un bot ni tú mismo.",ephemeral:true});
  const c=await pool.connect();
  try{
    await c.query("BEGIN");await lockProfiles(c,[sender,recipient.id]);
    const tool=await c.query(
      `SELECT ii.instance_id,ii.item_key,ii.upgrade_level,ii.durability,ii.max_durability,i.name
       FROM economy_item_instances ii JOIN economy_items i USING(item_key)
       WHERE ii.instance_id=$1 AND ii.user_id=$2 AND ii.market_listing_id IS NULL AND ii.equipped_slot IS NULL
         AND i.active=TRUE AND i.tradable=TRUE AND i.item_type='tool' FOR UPDATE OF ii`,[instanceId,sender]);
    if(!tool.rowCount){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"La herramienta no está disponible para regalar.",ephemeral:true});}
    await c.query("UPDATE economy_item_instances SET user_id=$2 WHERE instance_id=$1 AND user_id=$3",[instanceId,recipient.id,sender]);
    await c.query("INSERT INTO economy_item_action_log(interaction_id,user_id,target_user_id,item_key,action_key,metadata) VALUES($1,$2,$3,$4,'gift_tool',$5::jsonb)",[interaction.id,sender,recipient.id,tool.rows[0].item_key,JSON.stringify({instanceId})]);
    await c.query("COMMIT");
    const t=tool.rows[0];
    await replyEmbed(interaction, {content:"🎁 Has regalado **"+t.name+"** (nivel "+t.upgrade_level+", durabilidad "+(t.durability===null?"sin desgaste":t.durability+"/"+t.max_durability)+") a "+recipient.toString()+".",allowedMentions:{users:[recipient.id]}});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function chestView(interaction) {
  const userId=interaction.user.id;
  const r=await pool.query(
    `SELECT c.quantity,i.name,i.rarity FROM economy_personal_chest_items c JOIN economy_items i USING(item_key)
     WHERE c.user_id=$1 AND c.quantity>0 ORDER BY i.name`,[userId]);
  const a=await pool.query("SELECT capacity FROM economy_personal_chests WHERE user_id=$1",[userId]);
  const capacity=Number(a.rows[0]?.capacity??5000),used=r.rows.reduce((n,x)=>n+Number(x.quantity),0);
  const desc=r.rows.length?r.rows.map(x=>"• **"+x.name+"** ×"+x.quantity+" · "+x.rarity).join("\n"):"Tu cofre está vacío.";
  await replyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🧰 Tu cofre personal").setDescription(desc+"\n\nEspacio: **"+used+"/"+capacity+"** unidades.")],ephemeral:true});
}
async function moveChestItem(interaction,direction) {
  const key=interaction.options.getString("objeto",true),qty=interaction.options.getInteger("cantidad",true),userId=interaction.user.id,c=await pool.connect();
  try{
    await c.query("BEGIN");await lockProfiles(c,[userId]);
    await c.query("INSERT INTO economy_personal_chests(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
    await c.query("SELECT user_id FROM economy_personal_chests WHERE user_id=$1 FOR UPDATE",[userId]);
    const item=await c.query("SELECT name,stackable,item_type,max_stack FROM economy_items WHERE item_key=$1 AND active=TRUE FOR SHARE",[key]);
    if(!item.rowCount||!item.rows[0].stackable||["egg","pet","tool"].includes(item.rows[0].item_type)){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Solo puedes guardar objetos apilables. Huevos, mascotas y herramientas tienen su propio sistema.",ephemeral:true});}
    if(direction==="deposit"){
      const inv=await c.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[userId,key]);
      if(!inv.rowCount||Number(inv.rows[0].quantity)<qty){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No tienes suficientes unidades en tu inventario.",ephemeral:true});}
      const usage=await c.query("SELECT COALESCE(SUM(quantity),0)::bigint AS used FROM economy_personal_chest_items WHERE user_id=$1",[userId]);
      const a=await c.query("SELECT capacity FROM economy_personal_chests WHERE user_id=$1",[userId]);
      if(Number(usage.rows[0].used)+qty>Number(a.rows[0].capacity)){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu cofre no tiene espacio suficiente.",ephemeral:true});}
      await c.query("UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",[userId,key,qty]);
      await c.query("DELETE FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 AND quantity=0",[userId,key]);
      await c.query("INSERT INTO economy_personal_chest_items(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_personal_chest_items.quantity+EXCLUDED.quantity,updated_at=NOW()",[userId,key,qty]);
    } else {
      const chest=await c.query("SELECT quantity FROM economy_personal_chest_items WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[userId,key]);
      if(!chest.rowCount||Number(chest.rows[0].quantity)<qty){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"No tienes esa cantidad guardada en el cofre.",ephemeral:true});}
      const inv=await c.query("SELECT quantity FROM economy_global_inventory WHERE user_id=$1 AND item_key=$2 FOR UPDATE",[userId,key]);
      if(Number(inv.rows[0]?.quantity||0)+qty>Number(item.rows[0].max_stack)){await c.query("ROLLBACK");return replyEmbed(interaction, {content:"Tu inventario no tiene espacio suficiente para esa pila.",ephemeral:true});}
      await c.query("UPDATE economy_personal_chest_items SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2",[userId,key,qty]);
      await c.query("DELETE FROM economy_personal_chest_items WHERE user_id=$1 AND item_key=$2 AND quantity=0",[userId,key]);
      await c.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[userId,key,qty]);
    }
    await c.query("INSERT INTO economy_item_action_log(interaction_id,user_id,item_key,action_key,quantity) VALUES($1,$2,$3,$4,$5)",[interaction.id,userId,key,direction,qty]);
    await c.query("COMMIT");
    await replyEmbed(interaction, {content:(direction==="deposit"?"📥 Guardado en tu cofre: ":"📤 Retirado de tu cofre: ")+"**"+qty+" × "+item.rows[0].name+"**.",ephemeral:true});
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
export async function handleEconomyRpgItemsInteraction(interaction) {
  if(interaction.isAutocomplete()){
    if(interaction.commandName==="item"){
      if(interaction.options.getSubcommand()==="gifttool")await autocompleteTools(interaction);
      else await autocompleteInventory(interaction,interaction.options.getSubcommand()==="use"?"use":"inventory");
    } else if(interaction.commandName==="chest") {
      const sub=interaction.options.getSubcommand();
      if(sub==="deposit")await autocompleteInventory(interaction,"inventory");
      else if(sub==="withdraw")await autocompleteInventory(interaction,"chest");
      else await interaction.respond([]);
    }
    return;
  }
  if(!interaction.isChatInputCommand()||!interaction.inGuild())return;
  try{
    if(interaction.commandName==="item"){
      const sub=interaction.options.getSubcommand();
      if(sub==="use")return await useItem(interaction);
      if(sub==="gift")return await giftItem(interaction);
      if(sub==="gifttool")return await giftTool(interaction);
    }
    if(interaction.commandName==="chest"){
      const sub=interaction.options.getSubcommand();
      if(sub==="view")return await chestView(interaction);
      if(sub==="deposit"||sub==="withdraw")return await moveChestItem(interaction,sub);
    }
  }catch(error){
    console.error("[ECONOMÍA RPG · OBJETOS/COFRE] Error:",error);
    const payload={content:"No se pudo completar la gestión del objeto. Inténtalo de nuevo.",ephemeral:true};
    if(interaction.replied||interaction.deferred)await followUpEmbed(interaction, payload).catch(()=>{});
    else await replyEmbed(interaction, payload).catch(()=>{});
  }
}

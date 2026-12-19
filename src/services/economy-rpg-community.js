import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { recordRpgMissionProgress } from "./economy.js";

const CLUB_DEFAULTS={enabled:true,creation_cost:5000,max_members:25,xp_per_coin_donated:1,level_xp_base:1000,bank_deposit_limit:1000000,allow_member_deposits:true,allow_member_withdrawals:false,upgrades_enabled:true,upgrade_cost_multiplier:2};
const GOLEM_DEFAULTS={enabled:true,purchase_cost:10000,max_per_user:3,collection_interval_minutes:60,max_storage_per_golem:100,maintenance_interval_hours:24,maintenance_cost:250,upgrade_base_cost:2500,max_level:10,allowed_activities:["fishing","mining","exploration","woodcutting"]};
const UPGRADE_INFO={
  storage:{name:"Almacén",description:"Aumenta la capacidad compartida del almacén del club.",base:2500},
  recruitment:{name:"Reclutamiento",description:"Aumenta el límite de miembros del club en 5 por nivel.",base:4000},
  productivity:{name:"Productividad",description:"Aumenta la XP del club obtenida mediante donaciones.",base:5000}
};
export const economyRpgCommunityCommandDefinitions=[
  new SlashCommandBuilder().setName("club").setDescription("Crea y gestiona tu club RPG global.")
    .addSubcommand(s=>s.setName("create").setDescription("Crea un club nuevo.")
      .addStringOption(o=>o.setName("nombre").setDescription("Nombre único del club.").setRequired(true).setMaxLength(80))
      .addStringOption(o=>o.setName("descripcion").setDescription("Descripción del club.").setRequired(false).setMaxLength(500)))
    .addSubcommand(s=>s.setName("join").setDescription("Únete a un club.")
      .addStringOption(o=>o.setName("club").setDescription("Nombre exacto del club.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s=>s.setName("leave").setDescription("Sal de tu club actual."))
    .addSubcommand(s=>s.setName("disband").setDescription("Disuelve tu club y devuelve su banco al propietario."))
    .addSubcommand(s=>s.setName("storage").setDescription("Consulta el almacén compartido de tu club."))
    .addSubcommand(s=>s.setName("info").setDescription("Consulta un club.")
      .addStringOption(o=>o.setName("club").setDescription("Nombre del club (vacío: tu club).").setRequired(false).setMaxLength(80)))
    .addSubcommand(s=>s.setName("deposit").setDescription("Deposita monedas en el banco del club.")
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad de monedas.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand(s=>s.setName("withdraw").setDescription("Retira monedas del banco del club.")
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad de monedas.").setRequired(true).setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand(s=>s.setName("donate").setDescription("Dona objetos al almacén compartido.")
      .addStringOption(o=>o.setName("objeto").setDescription("Clave del objeto de tu inventario.").setRequired(true).setMaxLength(80))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad.").setRequired(true).setMinValue(1).setMaxValue(1000000)))
    .addSubcommand(s=>s.setName("take").setDescription("Retira objetos del almacén compartido.")
      .addStringOption(o=>o.setName("objeto").setDescription("Clave del objeto.").setRequired(true).setMaxLength(80))
      .addIntegerOption(o=>o.setName("cantidad").setDescription("Cantidad.").setRequired(true).setMinValue(1).setMaxValue(1000000)))
    .addSubcommand(s=>s.setName("role").setDescription("Asigna o retira el cargo de oficial.")
      .addUserOption(o=>o.setName("miembro").setDescription("Miembro del club.").setRequired(true))
      .addStringOption(o=>o.setName("cargo").setDescription("Cargo que tendrá.").setRequired(true).addChoices({name:"Oficial",value:"officer"},{name:"Miembro",value:"member"})))
    .addSubcommand(s=>s.setName("kick").setDescription("Expulsa a un miembro del club.")
      .addUserOption(o=>o.setName("miembro").setDescription("Miembro que quieres expulsar.").setRequired(true)))
    .addSubcommand(s=>s.setName("transfer").setDescription("Transfiere el liderazgo a otro miembro.")
      .addUserOption(o=>o.setName("miembro").setDescription("Nuevo propietario del club.").setRequired(true)))
    .addSubcommand(s=>s.setName("upgrade").setDescription("Mejora las instalaciones del club.")
      .addStringOption(o=>o.setName("mejora").setDescription("Instalación que quieres mejorar.").setRequired(true).addChoices(...Object.entries(UPGRADE_INFO).map(([value,v])=>({name:v.name,value})))) )
    .addSubcommand(s=>s.setName("top").setDescription("Consulta el ranking global de clubs."))
    .toJSON(),
  new SlashCommandBuilder().setName("golem").setDescription("Compra y administra tus gólems recolectores RPG.")
    .addSubcommand(s=>s.setName("buy").setDescription("Compra un gólem recolector.")
      .addStringOption(o=>o.setName("nombre").setDescription("Nombre del gólem.").setRequired(true).setMaxLength(80))
      .addStringOption(o=>o.setName("zona").setDescription("Clave de una zona desbloqueada.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s=>s.setName("list").setDescription("Consulta tus gólems y sus estados."))
    .addSubcommand(s=>s.setName("collect").setDescription("Recoge los recursos que ha reunido un gólem.")
      .addStringOption(o=>o.setName("golem").setDescription("ID del gólem.").setRequired(true).setMaxLength(36)))
    .addSubcommand(s=>s.setName("maintain").setDescription("Realiza el mantenimiento de un gólem.")
      .addStringOption(o=>o.setName("golem").setDescription("ID del gólem.").setRequired(true).setMaxLength(36)))
    .addSubcommand(s=>s.setName("upgrade").setDescription("Mejora el nivel de un gólem.")
      .addStringOption(o=>o.setName("golem").setDescription("ID del gólem.").setRequired(true).setMaxLength(36)))
    .addSubcommand(s=>s.setName("assign").setDescription("Cambia la zona de trabajo de un gólem.")
      .addStringOption(o=>o.setName("golem").setDescription("ID del gólem.").setRequired(true).setMaxLength(36))
      .addStringOption(o=>o.setName("zona").setDescription("Clave de la nueva zona desbloqueada.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s=>s.setName("club").setDescription("Asigna o retira un gólem de tu club.")
      .addStringOption(o=>o.setName("golem").setDescription("ID del gólem.").setRequired(true).setMaxLength(36))
      .addStringOption(o=>o.setName("club").setDescription("Nombre del club; escribe 'ninguno' para retirarlo.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s=>s.setName("rename").setDescription("Cambia el nombre de un gólem.")
      .addStringOption(o=>o.setName("golem").setDescription("ID del gólem.").setRequired(true).setMaxLength(36))
      .addStringOption(o=>o.setName("nombre").setDescription("Nuevo nombre.").setRequired(true).setMaxLength(80)))
    .toJSON()
];

async function getGuildRpgConfig(guildId){
  const result=await pool.query("SELECT settings FROM economy_settings WHERE guild_id=$1",[guildId]);
  const rpg=result.rows[0]?.settings?.rpg||{};
  return {
    enabled:rpg.enabled!==false,
    clubs:{...CLUB_DEFAULTS,...(rpg.clubs_settings||{})},
    golems:{...GOLEM_DEFAULTS,...(rpg.golems_settings||{})},
    activities:rpg.activities||{}
  };
}
async function ensureWallet(client,userId){
  await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
  await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",[userId]);
}
async function walletChange(client,userId,amount,type,guildId,metadata={}){
  await ensureWallet(client,userId);
  const locked=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[userId]);
  const balance=Number(locked.rows[0].balance);
  if(!Number.isSafeInteger(amount))throw new Error("La cantidad no es válida.");
  if(amount<0&&balance<Math.abs(amount)) throw new Error("No tienes suficientes monedas en tu monedero global.");
  const nextBalance=balance+amount;
  if(!Number.isSafeInteger(nextBalance)||nextBalance<0)throw new Error("La operación superaría el saldo permitido.");
  const updated=await client.query("UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+GREATEST($3,0),lifetime_spent=lifetime_spent+GREATEST(-$3,0),updated_at=NOW() WHERE user_id=$1 RETURNING balance",[userId,nextBalance,amount]);
  await client.query("INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)",[userId,amount,updated.rows[0].balance,type,guildId,JSON.stringify(metadata)]);
  return Number(updated.rows[0].balance);
}
async function getMembership(client,userId,lock=false){
  const r=await client.query(`SELECT c.*,m.role_key FROM economy_club_members m JOIN economy_clubs c USING(club_id) WHERE m.user_id=$1 LIMIT 1 ${lock?"FOR UPDATE OF m,c":""}`,[userId]);
  return r.rows[0]||null;
}
function clubLevelXp(level,base){return Math.max(1,level)*base;}
function getClubSettings(club){return {...CLUB_DEFAULTS,...(club?.settings_snapshot||{})};}
function getGolemSettings(golem,fallback){return {...GOLEM_DEFAULTS,...fallback,...(golem?.settings_snapshot||{})};}
async function addClubXp(client,club,amount,base){
  const currentXp=Number(club.xp)+Math.max(0,amount),level=Number(club.level);
  const discriminant=Math.pow(2*level-1,2)+(8*currentXp/base);
  const gainedLevels=Math.max(0,Math.floor((Math.sqrt(discriminant)-(2*level-1))/2));
  const xp=currentXp-Math.floor(base*gainedLevels*(2*level+gainedLevels-1)/2);
  const nextLevel=level+gainedLevels;
  await client.query("UPDATE economy_clubs SET xp=$2,level=$3 WHERE club_id=$1",[club.club_id,xp,nextLevel]);
  return {xp,level:nextLevel};
}
async function replyError(interaction,error,tag){
  console.error("[ECONOMÍA RPG "+tag+"]",error);
  const content=error instanceof Error?error.message:"No se pudo completar la operación.";
  if(interaction.deferred||interaction.replied) await followUpEmbed(interaction, {content,ephemeral:true}).catch(()=>{});
  else await replyEmbed(interaction, {content,ephemeral:true}).catch(()=>{});
}
async function withTransaction(fn){
  const client=await pool.connect();
  try{await client.query("BEGIN");const value=await fn(client);await client.query("COMMIT");return value;}
  catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
}
async function handleClub(interaction,sub,config){
  const userId=interaction.user.id,guildId=interaction.guildId;
  if(!guildId||!config.enabled||!config.clubs.enabled) return replyEmbed(interaction, {content:"Los Clubs RPG están desactivados en este servidor.",ephemeral:true});
  if(sub==="create"){
    const name=interaction.options.getString("nombre",true).trim(),description=interaction.options.getString("descripcion")||"";
    if(name.length<3) return replyEmbed(interaction, {content:"El nombre del club debe tener al menos 3 caracteres.",ephemeral:true});
    const result=await withTransaction(async client=>{
      await ensureWallet(client,userId);
      await client.query("SELECT user_id FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
      const existing=await getMembership(client,userId);
      if(existing) throw new Error("Ya perteneces a un club. Sal de él antes de crear otro.");
      const duplicate=await client.query("SELECT 1 FROM economy_clubs WHERE lower(name)=lower($1)",[name]);
      if(duplicate.rowCount)throw new Error("Ya existe un club con ese nombre.");
      const paid=config.clubs.creation_cost>0?await walletChange(client,userId,-config.clubs.creation_cost,"club_creation",guildId,{club_name:name}):Number((await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1",[userId])).rows[0].balance);
      const created=await client.query("INSERT INTO economy_clubs(name,owner_id,description,created_guild_id,settings_snapshot) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING club_id",[name,userId,description,guildId,JSON.stringify(config.clubs)]);
      const clubId=created.rows[0].club_id;
      await client.query("INSERT INTO economy_club_members(club_id,user_id,role_key) VALUES($1,$2,'owner')",[clubId,userId]);
      return {clubId,balance:paid};
    });
    return replyEmbed(interaction, {content:"🏰 Club **"+name+"** creado. ID: `"+result.clubId+"`. Saldo global: **"+result.balance.toLocaleString("es-ES")+"** monedas.",ephemeral:false});
  }
  if(sub==="join"){
    const name=interaction.options.getString("club",true).trim();
    await withTransaction(async client=>{
      await ensureWallet(client,userId);
      await client.query("SELECT user_id FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
      const club=await client.query("SELECT * FROM economy_clubs WHERE lower(name)=lower($1) FOR UPDATE",[name]);
      if(!club.rowCount) throw new Error("No existe ese club.");
      if(await getMembership(client,userId)) throw new Error("Ya perteneces a un club. Solo puedes estar en uno a la vez.");
      const count=await client.query("SELECT COUNT(*)::int AS count FROM economy_club_members WHERE club_id=$1",[club.rows[0].club_id]);
      const upgrade=await client.query("SELECT level FROM economy_club_upgrades WHERE club_id=$1 AND upgrade_key='recruitment'",[club.rows[0].club_id]);
      const clubSettings=getClubSettings(club.rows[0]);
      const maxMembers=clubSettings.max_members+Number(upgrade.rows[0]?.level||0)*5;
      if(Number(count.rows[0].count)>=maxMembers) throw new Error("Este club ha alcanzado su límite de miembros.");
      await client.query("INSERT INTO economy_club_members(club_id,user_id,role_key) VALUES($1,$2,'member')",[club.rows[0].club_id,userId]);
    });
    return replyEmbed(interaction, {content:"Te has unido al club **"+name+"**.",ephemeral:false});
  }
  if(sub==="leave"){
    const result=await withTransaction(async client=>{
      const member=await getMembership(client,userId,true);
      if(!member) throw new Error("No perteneces a ningún club.");
      if(member.role_key==="owner") throw new Error("El propietario debe transferir el liderazgo o disolver el club antes de salir.");
      await client.query("DELETE FROM economy_club_members WHERE club_id=$1 AND user_id=$2",[member.club_id,userId]);
      return member.name;
    });
    return replyEmbed(interaction, {content:"Has salido del club **"+result+"**.",ephemeral:true});
  }
  if(sub==="disband"){
    const result=await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club||club.role_key!=="owner")throw new Error("Solo el propietario puede disolver el club.");
      const assigned=await client.query("SELECT COUNT(*)::int AS count FROM economy_golems WHERE club_id=$1",[club.club_id]);
      if(Number(assigned.rows[0].count)>0)throw new Error("Antes de disolver el club, desvincula sus gólems con /golem club y la opción ninguno.");
      const bank=Number(club.bank_balance);
      if(bank>0)await walletChange(client,userId,bank,"club_disband_refund",guildId,{club_id:club.club_id});
      const storage=await client.query(
        "SELECT COALESCE(SUM(quantity),0)::bigint AS total,COUNT(*)::int AS item_types FROM economy_club_storage WHERE club_id=$1 AND quantity>0",
        [club.club_id]
      );
      await client.query(
        "INSERT INTO economy_global_inventory(user_id,item_key,quantity) SELECT $1,item_key,quantity FROM economy_club_storage WHERE club_id=$2 AND quantity>0 ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",
        [userId,club.club_id]
      );
      await client.query("DELETE FROM economy_clubs WHERE club_id=$1",[club.club_id]);
      return {name:club.name,refund:bank,items:Number(storage.rows[0].total),itemTypes:Number(storage.rows[0].item_types)};
    });
    return replyEmbed(interaction, {content:"El club **"+result.name+"** ha sido disuelto.\n• Reembolso al monedero global: "+result.refund.toLocaleString("es-ES")+" monedas.\n• Objetos transferidos al inventario global: "+result.items.toLocaleString("es-ES")+" unidades de "+result.itemTypes.toLocaleString("es-ES")+" tipos.",ephemeral:false});
  }
  if(sub==="storage"){
    const member=await getMembership(pool,userId);
    if(!member)return replyEmbed(interaction, {content:"No perteneces a ningún club.",ephemeral:true});
    const [result,upgrade,totalResult]=await Promise.all([
      pool.query("SELECT s.item_key,s.quantity,i.name FROM economy_club_storage s JOIN economy_items i USING(item_key) WHERE s.club_id=$1 AND s.quantity>0 ORDER BY i.name LIMIT 15",[member.club_id]),
      pool.query("SELECT level FROM economy_club_upgrades WHERE club_id=$1 AND upgrade_key='storage'",[member.club_id]),
      pool.query("SELECT COALESCE(SUM(quantity),0)::bigint AS total FROM economy_club_storage WHERE club_id=$1",[member.club_id])
    ]);
    const capacity=1000+Number(upgrade.rows[0]?.level||0)*5000;
    const total=Number(totalResult.rows[0].total);
    const lines=result.rows.map(row=>"• **"+row.name+"** × "+Number(row.quantity).toLocaleString("es-ES"));
    return replyEmbed(interaction, {content:("📦 **Almacén de "+member.name+"** · "+total.toLocaleString("es-ES")+"/"+capacity.toLocaleString("es-ES")+" unidades\n"+(lines.join("\n")||"Está vacío.")+(result.rowCount===15?"\nMostrando los primeros 15 objetos.":"")).slice(0,1850),ephemeral:true});
  }
  if(sub==="info"){
    const name=interaction.options.getString("club");
    const result=name
      ? await pool.query("SELECT c.*,COUNT(m.user_id)::int AS members FROM economy_clubs c LEFT JOIN economy_club_members m USING(club_id) WHERE lower(c.name)=lower($1) GROUP BY c.club_id",[name])
      : await pool.query("SELECT c.*,COUNT(m.user_id)::int AS members FROM economy_clubs c LEFT JOIN economy_club_members m USING(club_id) WHERE c.club_id=(SELECT club_id FROM economy_club_members WHERE user_id=$1 LIMIT 1) GROUP BY c.club_id",[userId]);
    if(!result.rowCount) return replyEmbed(interaction, {content:"No se encontró el club.",ephemeral:true});
    const c=result.rows[0];
    const upgrades=await pool.query("SELECT upgrade_key,level FROM economy_club_upgrades WHERE club_id=$1 ORDER BY upgrade_key",[c.club_id]);
    const members=await pool.query("SELECT user_id,role_key FROM economy_club_members WHERE club_id=$1 ORDER BY CASE role_key WHEN 'owner' THEN 0 WHEN 'officer' THEN 1 ELSE 2 END,joined_at LIMIT 20",[c.club_id]);
    const storageTotal=await pool.query("SELECT COALESCE(SUM(quantity),0)::bigint AS total FROM economy_club_storage WHERE club_id=$1",[c.club_id]);
    const storageUpgrade=upgrades.rows.find(x=>x.upgrade_key==="storage");
    const storageCapacity=1000+Number(storageUpgrade?.level||0)*5000;
    const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("🏰 "+c.name).setDescription(c.description||"Sin descripción.")
      .addFields({name:"Nivel",value:String(c.level),inline:true},{name:"XP",value:Number(c.xp).toLocaleString("es-ES"),inline:true},{name:"Miembros",value:String(c.members),inline:true},{name:"Banco",value:Number(c.bank_balance).toLocaleString("es-ES")+" 🪙",inline:true},{name:"Almacén",value:Number(storageTotal.rows[0].total).toLocaleString("es-ES")+"/"+storageCapacity.toLocaleString("es-ES"),inline:true},{name:"Cargos",value:members.rows.map(x=>"<@"+x.user_id+"> · "+x.role_key).join("\n")||"Sin miembros",inline:false},{name:"Mejoras",value:upgrades.rows.map(x=>x.upgrade_key+" Nv. "+x.level).join("\n")||"Ninguna",inline:false})
      .setFooter({text:"ID "+c.club_id});
    return replyEmbed(interaction, {embeds:[embed],ephemeral:false});
  }
  if(sub==="top"){
    const result=await pool.query("SELECT name,level,xp,bank_balance,(SELECT COUNT(*) FROM economy_club_members m WHERE m.club_id=c.club_id)::int AS members FROM economy_clubs c ORDER BY level DESC,xp DESC LIMIT 10");
    const lines=result.rows.map((x,i)=>"`"+(i+1)+".` **"+x.name+"** · Nv. "+x.level+" · "+x.members+" miembros · "+Number(x.bank_balance).toLocaleString("es-ES")+" 🪙");
    return replyEmbed(interaction, {content:lines.join("\n")||"Todavía no hay clubs.",ephemeral:false});
  }
  if(sub==="deposit"||sub==="withdraw"){
    const amount=interaction.options.getInteger("cantidad",true);
    const result=await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club) throw new Error("No perteneces a ningún club.");
      const clubSettings=getClubSettings(club);
      if(amount>clubSettings.bank_deposit_limit) throw new Error("La cantidad supera el límite configurado por operación del club.");
      if(sub==="withdraw"&&club.role_key!=="owner"&&club.role_key!=="officer"&&!clubSettings.allow_member_withdrawals) throw new Error("Solo el propietario y los oficiales pueden retirar fondos.");
      if(sub==="deposit"&&!clubSettings.allow_member_deposits&&club.role_key==="member") throw new Error("Los depósitos de miembros están desactivados.");
      if(sub==="deposit"){
        const nextBank=Number(club.bank_balance)+amount;
        if(!Number.isSafeInteger(nextBank)||nextBank>1000000000000)throw new Error("El banco del club ha alcanzado su límite de 1.000.000.000.000 monedas.");
        await walletChange(client,userId,-amount,"club_deposit",guildId,{club_id:club.club_id});
        await client.query("UPDATE economy_clubs SET bank_balance=$2 WHERE club_id=$1",[club.club_id,nextBank]);
        const productivity=await client.query("SELECT level FROM economy_club_upgrades WHERE club_id=$1 AND upgrade_key='productivity'",[club.club_id]);
        const xp=Math.floor(amount*clubSettings.xp_per_coin_donated*(1+Number(productivity.rows[0]?.level||0)*0.1));
        await addClubXp(client,club,xp,clubSettings.level_xp_base);
      }else{
        const locked=await client.query("SELECT bank_balance FROM economy_clubs WHERE club_id=$1 FOR UPDATE",[club.club_id]);
        if(Number(locked.rows[0].bank_balance)<amount) throw new Error("El banco del club no tiene fondos suficientes.");
        await client.query("UPDATE economy_clubs SET bank_balance=bank_balance-$2 WHERE club_id=$1",[club.club_id,amount]);
        await walletChange(client,userId,amount,"club_withdrawal",guildId,{club_id:club.club_id});
      }
      return club.name;
    });
    if(sub==="deposit")await recordRpgMissionProgress({userId,type:"club_contribution"}).catch(error=>console.error("[MISIONES RPG] Error registrando aportación al club:",error));
    return replyEmbed(interaction, {content:(sub==="deposit"?"Has depositado ":"Has retirado ")+amount.toLocaleString("es-ES")+" monedas "+(sub==="deposit"?"en":"del")+" banco de **"+result+"**.",ephemeral:false});
  }
  if(sub==="donate"||sub==="take"){
    const itemKey=interaction.options.getString("objeto",true).trim().toLowerCase(),quantity=interaction.options.getInteger("cantidad",true);
    const result=await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club) throw new Error("No perteneces a ningún club.");
      const item=await client.query("SELECT name,active,stackable FROM economy_items WHERE item_key=$1",[itemKey]);
      if(!item.rowCount||!item.rows[0].active||!item.rows[0].stackable) throw new Error("El objeto no existe, está inactivo o no se puede almacenar.");
      if(sub==="donate"){
        const storedTotal=await client.query("SELECT COALESCE(SUM(quantity),0)::bigint AS total FROM economy_club_storage WHERE club_id=$1",[club.club_id]);
        const storageUpgrade=await client.query("SELECT level FROM economy_club_upgrades WHERE club_id=$1 AND upgrade_key='storage'",[club.club_id]);
        const storageLimit=1000+Number(storageUpgrade.rows[0]?.level||0)*5000;
        if(Number(storedTotal.rows[0].total)+quantity>storageLimit)throw new Error("El almacén del club está lleno. Capacidad: "+storageLimit.toLocaleString("es-ES")+" unidades.");
        const inv=await client.query("UPDATE economy_global_inventory SET quantity=quantity-$3,updated_at=NOW() WHERE user_id=$1 AND item_key=$2 AND quantity >= $3 RETURNING quantity",[userId,itemKey,quantity]);
        if(!inv.rowCount) throw new Error("No tienes esa cantidad disponible en tu inventario.");
        await client.query("INSERT INTO economy_club_storage(club_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(club_id,item_key) DO UPDATE SET quantity=economy_club_storage.quantity+EXCLUDED.quantity,updated_at=NOW()",[club.club_id,itemKey,quantity]);
      }else{
        const clubSettings=getClubSettings(club);
        if(club.role_key!=="owner"&&club.role_key!=="officer"&&!clubSettings.allow_member_withdrawals) throw new Error("Solo el propietario y los oficiales pueden retirar objetos.");
        const stored=await client.query("UPDATE economy_club_storage SET quantity=quantity-$3,updated_at=NOW() WHERE club_id=$1 AND item_key=$2 AND quantity >= $3 RETURNING quantity",[club.club_id,itemKey,quantity]);
        if(!stored.rowCount) throw new Error("El almacén del club no tiene esa cantidad.");
        await client.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[userId,itemKey,quantity]);
      }
      return item.rows[0].name;
    });
    if(sub==="donate")await recordRpgMissionProgress({userId,type:"club_contribution"}).catch(error=>console.error("[MISIONES RPG] Error registrando aportación al club:",error));
    return replyEmbed(interaction, {content:(sub==="donate"?"Has aportado ":"Has retirado ")+quantity+" × **"+result+"** "+(sub==="donate"?"al":"del")+" almacén del club.",ephemeral:false});
  }
  if(sub==="role"){
    const target=interaction.options.getUser("miembro",true),role=interaction.options.getString("cargo",true);
    await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club||club.role_key!=="owner") throw new Error("Solo el propietario puede gestionar los cargos.");
      if(target.id===userId) throw new Error("No puedes cambiar tu propio cargo.");
      const changed=await client.query("UPDATE economy_club_members SET role_key=$3 WHERE club_id=$1 AND user_id=$2 AND role_key<>'owner' RETURNING user_id",[club.club_id,target.id,role]);
      if(!changed.rowCount) throw new Error("Ese usuario no es miembro de tu club.");
    });
    return replyEmbed(interaction, {content:"Cargo actualizado para <@"+target.id+">.",allowedMentions:{users:[target.id]}});
  }
  if(sub==="kick"){
    const target=interaction.options.getUser("miembro",true);
    if(target.id===userId)return replyEmbed(interaction, {content:"No puedes expulsarte a ti mismo; usa /club leave.",ephemeral:true});
    await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club||!["owner","officer"].includes(club.role_key))throw new Error("Solo el propietario y los oficiales pueden expulsar miembros.");
      if(club.role_key==="officer"){
        const targetRole=await client.query("SELECT role_key FROM economy_club_members WHERE club_id=$1 AND user_id=$2",[club.club_id,target.id]);
        if(targetRole.rows[0]?.role_key!=="member")throw new Error("Los oficiales solo pueden expulsar a miembros normales.");
      }
      const removed=await client.query("DELETE FROM economy_club_members WHERE club_id=$1 AND user_id=$2 AND role_key<>'owner' RETURNING user_id",[club.club_id,target.id]);
      if(!removed.rowCount)throw new Error("Ese usuario no es un miembro expulsable de tu club.");
    });
    return replyEmbed(interaction, {content:"<@"+target.id+"> ha sido expulsado del club.",allowedMentions:{users:[target.id]}});
  }
  if(sub==="transfer"){
    const target=interaction.options.getUser("miembro",true);
    if(target.bot||target.id===userId)return replyEmbed(interaction, {content:"El nuevo propietario debe ser otro usuario humano.",ephemeral:true});
    await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club||club.role_key!=="owner")throw new Error("Solo el propietario actual puede transferir el club.");
      const member=await client.query("SELECT 1 FROM economy_club_members WHERE club_id=$1 AND user_id=$2 FOR UPDATE",[club.club_id,target.id]);
      if(!member.rowCount)throw new Error("El nuevo propietario debe pertenecer al club.");
      await client.query("UPDATE economy_club_members SET role_key='officer' WHERE club_id=$1 AND user_id=$2",[club.club_id,userId]);
      await client.query("UPDATE economy_club_members SET role_key='owner' WHERE club_id=$1 AND user_id=$2",[club.club_id,target.id]);
      await client.query("UPDATE economy_clubs SET owner_id=$2 WHERE club_id=$1",[club.club_id,target.id]);
    });
    return replyEmbed(interaction, {content:"El liderazgo del club se ha transferido a <@"+target.id+">.",allowedMentions:{users:[target.id]}});
  }
  if(sub==="upgrade"){
    const key=interaction.options.getString("mejora",true),info=UPGRADE_INFO[key];
    await withTransaction(async client=>{
      const club=await getMembership(client,userId,true);
      if(!club||club.role_key!=="owner") throw new Error("Solo el propietario puede mejorar el club.");
      const clubSettings=getClubSettings(club);
      if(!clubSettings.upgrades_enabled) throw new Error("Las mejoras de este club están desactivadas.");
      const current=await client.query("SELECT level FROM economy_club_upgrades WHERE club_id=$1 AND upgrade_key=$2 FOR UPDATE",[club.club_id,key]);
      const level=Number(current.rows[0]?.level||0),cost=Math.floor(info.base*Math.pow(clubSettings.upgrade_cost_multiplier,level));
      if(level>=20||!Number.isSafeInteger(cost)||cost<1)throw new Error("Esta mejora ha alcanzado su límite de nivel o coste.");
      const bank=await client.query("SELECT bank_balance FROM economy_clubs WHERE club_id=$1 FOR UPDATE",[club.club_id]);
      if(Number(bank.rows[0].bank_balance)<cost) throw new Error("El banco del club necesita "+cost.toLocaleString("es-ES")+" monedas para esta mejora.");
      await client.query("UPDATE economy_clubs SET bank_balance=bank_balance-$2 WHERE club_id=$1",[club.club_id,cost]);
      await client.query("INSERT INTO economy_club_upgrades(club_id,upgrade_key,level) VALUES($1,$2,1) ON CONFLICT(club_id,upgrade_key) DO UPDATE SET level=economy_club_upgrades.level+1,updated_at=NOW()",[club.club_id,key]);
    });
    return replyEmbed(interaction, {content:"Mejora **"+info.name+"** comprada con el banco del club.",ephemeral:false});
  }
}
function isRpgActivityEnabled(config,activityType){
  return config.activities?.[activityType]?.enabled !== false;
}
function chooseLoot(rows){
  const total=rows.reduce((sum,row)=>sum+Number(row.drop_weight),0);
  if(!total)return null;
  let roll=Math.random()*total;
  for(const row of rows){roll-=Number(row.drop_weight);if(roll<0)return row;}
  return rows.at(-1)||null;
}
async function handleGolem(interaction,sub,config){
  const userId=interaction.user.id,guildId=interaction.guildId;
  if(!guildId||!config.enabled||!config.golems.enabled) return replyEmbed(interaction, {content:"Los Gólems RPG están desactivados en este servidor.",ephemeral:true});
  if(sub==="buy"){
    const name=interaction.options.getString("nombre",true).trim(),locationKey=interaction.options.getString("zona",true).trim();
    if(name.length<2)return replyEmbed(interaction, {content:"El nombre debe tener al menos 2 caracteres.",ephemeral:true});
    const result=await withTransaction(async client=>{
      const location=await client.query("SELECT location_key,name,activity_type,required_level,metadata FROM economy_locations WHERE location_key=$1 AND active=TRUE",[locationKey]);
      if(!location.rowCount)throw new Error("La zona no existe o está inactiva.");
      if(!config.golems.allowed_activities.includes(location.rows[0].activity_type))throw new Error("Esta actividad no está permitida para los gólems en este servidor.");
      if(!isRpgActivityEnabled(config,location.rows[0].activity_type))throw new Error("La actividad de esta zona está desactivada en este servidor.");
      await ensureWallet(client,userId);
      await client.query("SELECT user_id FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
      const profile=await client.query("SELECT level FROM economy_profiles WHERE user_id=$1 FOR UPDATE",[userId]);
      if(Number(profile.rows[0].level)<Number(location.rows[0].required_level))throw new Error("Necesitas nivel "+location.rows[0].required_level+" para asignar un gólem a esta zona.");
      const unlocked=await client.query("SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",[userId,locationKey]);
      if(!unlocked.rowCount)throw new Error("Primero debes desbloquear esta zona realizando su actividad.");
      const prerequisite=location.rows[0].metadata?.requires_location_key;
      if(prerequisite){const pre=await client.query("SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",[userId,prerequisite]);if(!pre.rowCount)throw new Error("Primero debes desbloquear la zona requerida: "+prerequisite+".");}
      const count=await client.query("SELECT COUNT(*)::int AS count FROM economy_golems WHERE owner_id=$1",[userId]);
      if(Number(count.rows[0].count)>=config.golems.max_per_user)throw new Error("Has alcanzado el límite de gólems por jugador.");
      await walletChange(client,userId,-config.golems.purchase_cost,"golem_purchase",guildId,{location_key:locationKey});
      const due=new Date(Date.now()+config.golems.maintenance_interval_hours*3600000);
      const created=await client.query("INSERT INTO economy_golems(owner_id,location_key,name,maintenance_due_at,metadata,settings_snapshot,created_guild_id) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) RETURNING golem_id",[userId,locationKey,name,due,JSON.stringify({storage:{}}),JSON.stringify({collection_interval_minutes:config.golems.collection_interval_minutes,max_storage_per_golem:config.golems.max_storage_per_golem,maintenance_interval_hours:config.golems.maintenance_interval_hours,maintenance_cost:config.golems.maintenance_cost,upgrade_base_cost:config.golems.upgrade_base_cost,max_level:config.golems.max_level}),guildId]);
      return created.rows[0].golem_id;
    });
    return replyEmbed(interaction, {content:"🤖 Has comprado **"+name+"**. ID: `"+result+"`. Su primer mantenimiento será necesario en "+config.golems.maintenance_interval_hours+" h.",ephemeral:false});
  }
  if(sub==="list"){
    const result=await pool.query("SELECT g.golem_id,g.name,g.level,g.location_key,l.name AS location_name,l.activity_type,g.active,g.last_collected_at,g.maintenance_due_at,g.club_id,c.name AS club_name,g.created_guild_id FROM economy_golems g JOIN economy_locations l USING(location_key) LEFT JOIN economy_clubs c USING(club_id) WHERE g.owner_id=$1 ORDER BY g.created_at LIMIT 20",[userId]);
    const embed=new EmbedBuilder().setColor(0x2b2d31).setTitle("🤖 Tus gólems").setDescription(result.rows.map(g=>"**"+g.name+"** · Nv. "+g.level+"\nZona: "+g.location_name+" · "+g.activity_type+"\nID: `"+g.golem_id+"`\nServidor de compra: `"+(g.created_guild_id||"anterior")+"`\nMantenimiento: "+(g.maintenance_due_at?"<t:"+Math.floor(new Date(g.maintenance_due_at).getTime()/1000)+":R>":"pendiente")+(g.club_name?"\nClub: "+g.club_name:"")).join("\n\n").slice(0,3900)||"Todavía no tienes gólems.");
    return replyEmbed(interaction, {embeds:[embed],ephemeral:true});
  }
  const golemId=interaction.options.getString("golem",true);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(golemId))throw new Error("El ID del gólem no tiene un formato válido.");
  if(sub==="collect"){
    const result=await withTransaction(async client=>{
      const found=await client.query("SELECT g.*,l.activity_type,l.name AS location_name FROM economy_golems g JOIN economy_locations l USING(location_key) WHERE g.golem_id=$1 AND g.owner_id=$2 FOR UPDATE",[golemId,userId]);
      if(!found.rowCount)throw new Error("No se encontró ese gólem.");
      const g=found.rows[0],golemSettings=getGolemSettings(g,config.golems);
      if(g.active===false)throw new Error("Este gólem está desactivado.");
      if(!config.golems.allowed_activities.includes(g.activity_type)||!isRpgActivityEnabled(config,g.activity_type))throw new Error("La actividad de la zona de este gólem no está permitida en este servidor.");
      if(g.maintenance_due_at&&new Date(g.maintenance_due_at)<=new Date())throw new Error("Necesita mantenimiento antes de volver a recolectar.");
      const now=Date.now(),last=g.last_collected_at?new Date(g.last_collected_at).getTime():new Date(g.created_at).getTime();
      const elapsed=Math.floor((now-last)/(golemSettings.collection_interval_minutes*60000));
      if(elapsed<1)throw new Error("Aún no ha terminado su intervalo de recolección. Vuelve más tarde.");
      const intervals=Math.min(elapsed,24);
      const capacity=golemSettings.max_storage_per_golem*Number(g.level);
      const loot=await client.query("SELECT lt.item_key,lt.min_quantity,lt.max_quantity,lt.drop_weight,i.name,i.active FROM economy_loot_tables lt JOIN economy_items i USING(item_key) WHERE lt.location_key=$1 AND i.active=TRUE ORDER BY lt.id",[g.location_key]);
      if(!loot.rowCount)throw new Error("Esta zona no tiene recursos configurados para recolectar.");
      let collected=0;const items={};
      for(let i=0;i<intervals&&collected<capacity;i++){
        const drop=chooseLoot(loot.rows);if(!drop)break;
        const qty=Math.min(capacity-collected,Number(drop.min_quantity)+Math.floor(Math.random()*(Number(drop.max_quantity)-Number(drop.min_quantity)+1)));
        items[drop.item_key]=(items[drop.item_key]||0)+qty;collected+=qty;
      }
      if(!collected)throw new Error("No se han encontrado recursos.");
      const clubItems={},personalItems={};
      if(g.club_id){
        const member=await client.query("SELECT 1 FROM economy_club_members WHERE club_id=$1 AND user_id=$2",[g.club_id,userId]);
        if(member.rowCount){
          await client.query("SELECT club_id FROM economy_clubs WHERE club_id=$1 FOR UPDATE",[g.club_id]);
          const stored=await client.query("SELECT COALESCE(SUM(quantity),0)::bigint AS total FROM economy_club_storage WHERE club_id=$1",[g.club_id]);
          const storageUpgrade=await client.query("SELECT level FROM economy_club_upgrades WHERE club_id=$1 AND upgrade_key='storage'",[g.club_id]);
          let remaining=Math.max(0,1000+Number(storageUpgrade.rows[0]?.level||0)*5000-Number(stored.rows[0].total));
          for(const [key,qty] of Object.entries(items)){
            const accepted=Math.min(remaining,qty),overflow=qty-accepted;
            if(accepted>0){
              await client.query("INSERT INTO economy_club_storage(club_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(club_id,item_key) DO UPDATE SET quantity=economy_club_storage.quantity+EXCLUDED.quantity,updated_at=NOW()",[g.club_id,key,accepted]);
              clubItems[key]=accepted;
            }
            if(overflow>0)personalItems[key]=overflow;
            remaining-=accepted;
          }
        }else Object.assign(personalItems,items);
      }else Object.assign(personalItems,items);
      for(const [key,qty] of Object.entries(personalItems)){
        await client.query("INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",[userId,key,qty]);
      }
      const clubCollected=Object.values(clubItems).reduce((sum,qty)=>sum+qty,0);
      const personalCollected=Object.values(personalItems).reduce((sum,qty)=>sum+qty,0);
      collected=clubCollected+personalCollected;
      await client.query("UPDATE economy_golems SET last_collected_at=NOW() WHERE golem_id=$1",[g.golem_id]);
      return {clubItems,personalItems,intervals,collected,club:Boolean(g.club_id)&&clubCollected>0};
    });
    await recordRpgMissionProgress({userId,type:"golem_collect"}).catch(error=>console.error("[MISIONES RPG] Error registrando recolección de gólem:",error));
    const formatItems=async rows=>Promise.all(Object.entries(rows).map(async([key,qty])=>{const r=await pool.query("SELECT name FROM economy_items WHERE item_key=$1",[key]);return "• "+(r.rows[0]?.name||key)+" × "+qty;}));
    const clubDetails=await formatItems(result.clubItems),personalDetails=await formatItems(result.personalItems);
    const destinations=[clubDetails.length?"Almacén del club:\n"+clubDetails.join("\n"):"",personalDetails.length?"Tu inventario global:\n"+personalDetails.join("\n"):""].filter(Boolean).join("\n");
    return replyEmbed(interaction, {content:"🤖 **"+result.collected+" recursos recolectados** tras "+result.intervals+" intervalo(s).\n"+destinations,ephemeral:false});
  }
  if(sub==="maintain"){
    const result=await withTransaction(async client=>{
      const row=await client.query("SELECT * FROM economy_golems WHERE golem_id=$1 AND owner_id=$2 FOR UPDATE",[golemId,userId]);
      if(!row.rowCount)throw new Error("No se encontró ese gólem.");
      const g=row.rows[0],golemSettings=getGolemSettings(g,config.golems);
      if(g.maintenance_due_at&&new Date(g.maintenance_due_at)>new Date())throw new Error("Todavía no necesita mantenimiento.");
      if(golemSettings.maintenance_cost>0)await walletChange(client,userId,-golemSettings.maintenance_cost,"golem_maintenance",guildId,{golem_id:golemId});
      await client.query("UPDATE economy_golems SET maintenance_due_at=NOW()+($2::int * INTERVAL '1 hour'),active=TRUE WHERE golem_id=$1",[golemId,golemSettings.maintenance_interval_hours]);
      return golemSettings.maintenance_interval_hours;
    });
    return replyEmbed(interaction, {content:"Mantenimiento completado. El gólem vuelve a trabajar durante "+result+" horas.",ephemeral:false});
  }
  if(sub==="upgrade"){
    const result=await withTransaction(async client=>{
      const row=await client.query("SELECT level,settings_snapshot FROM economy_golems WHERE golem_id=$1 AND owner_id=$2 FOR UPDATE",[golemId,userId]);
      if(!row.rowCount)throw new Error("No se encontró ese gólem.");
      const level=Number(row.rows[0].level),golemSettings=getGolemSettings(row.rows[0],config.golems);
      if(level>=golemSettings.max_level)throw new Error("Este gólem ya alcanzó el nivel máximo.");
      const cost=golemSettings.upgrade_base_cost*level;
      await walletChange(client,userId,-cost,"golem_upgrade",guildId,{golem_id:golemId,level:level+1});
      await client.query("UPDATE economy_golems SET level=level+1 WHERE golem_id=$1",[golemId]);
      return {level:level+1,cost};
    });
    return replyEmbed(interaction, {content:"Gólem mejorado al nivel **"+result.level+"** por "+result.cost.toLocaleString("es-ES")+" monedas. Su capacidad de recogida también aumenta.",ephemeral:false});
  }
  if(sub==="assign"){
    const locationKey=interaction.options.getString("zona",true);
    const row=await pool.query("SELECT activity_type,name,required_level,metadata FROM economy_locations WHERE location_key=$1 AND active=TRUE",[locationKey]);
    if(!row.rowCount||!config.golems.allowed_activities.includes(row.rows[0].activity_type)||!isRpgActivityEnabled(config,row.rows[0].activity_type))return replyEmbed(interaction, {content:"La zona no existe, está inactiva o su actividad no está permitida en este servidor.",ephemeral:true});
    const profile=await pool.query("SELECT level FROM economy_profiles WHERE user_id=$1",[userId]);
    if(Number(profile.rows[0]?.level||1)<Number(row.rows[0].required_level))return replyEmbed(interaction, {content:"Necesitas nivel "+row.rows[0].required_level+" para esa zona.",ephemeral:true});
    const unlocked=await pool.query("SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",[userId,locationKey]);
    if(!unlocked.rowCount)return replyEmbed(interaction, {content:"Primero debes desbloquear esta zona realizando su actividad.",ephemeral:true});
    const prerequisite=row.rows[0].metadata?.requires_location_key;
    if(prerequisite){const pre=await pool.query("SELECT 1 FROM economy_user_locations WHERE user_id=$1 AND location_key=$2",[userId,prerequisite]);if(!pre.rowCount)return replyEmbed(interaction, {content:"Primero debes desbloquear la zona requerida: "+prerequisite+".",ephemeral:true});}
    await pool.query("UPDATE economy_golems SET location_key=$3,last_collected_at=NOW() WHERE golem_id=$1 AND owner_id=$2",[golemId,userId,locationKey]).then(r=>{if(!r.rowCount)throw new Error("No se encontró ese gólem.");});
    return replyEmbed(interaction, {content:"Gólem asignado a **"+row.rows[0].name+"**. Su siguiente ciclo empieza ahora.",ephemeral:false});
  }
  if(sub==="club"){
    const clubName=interaction.options.getString("club",true).trim();
    const result=await withTransaction(async client=>{
      const g=await client.query("SELECT golem_id FROM economy_golems WHERE golem_id=$1 AND owner_id=$2 FOR UPDATE",[golemId,userId]);
      if(!g.rowCount)throw new Error("No se encontró ese gólem.");
      if(clubName.toLowerCase()==="ninguno"||clubName.toLowerCase()==="none"){
        await client.query("UPDATE economy_golems SET club_id=NULL WHERE golem_id=$1",[golemId]);return null;
      }
      const club=await client.query("SELECT club_id FROM economy_clubs WHERE lower(name)=lower($1)",[clubName]);
      if(!club.rowCount)throw new Error("No existe ese club.");
      const member=await client.query("SELECT 1 FROM economy_club_members WHERE club_id=$1 AND user_id=$2",[club.rows[0].club_id,userId]);
      if(!member.rowCount)throw new Error("Solo puedes asignar tu gólem a un club al que pertenezcas.");
      await client.query("UPDATE economy_golems SET club_id=$2 WHERE golem_id=$1",[golemId,club.rows[0].club_id]);return clubName;
    });
    return replyEmbed(interaction, {content:result?"Gólem asignado al almacén compartido de **"+result+"**.":"Gólem desvinculado del club.",ephemeral:false});
  }
  if(sub==="rename"){
    const name=interaction.options.getString("nombre",true).trim();
    if(name.length<2)return replyEmbed(interaction, {content:"El nombre debe tener al menos 2 caracteres.",ephemeral:true});
    const updated=await pool.query("UPDATE economy_golems SET name=$3 WHERE golem_id=$1 AND owner_id=$2",[golemId,userId,name]);
    if(!updated.rowCount)return replyEmbed(interaction, {content:"No se encontró ese gólem.",ephemeral:true});
    return replyEmbed(interaction, {content:"Tu gólem ahora se llama **"+name+"**.",ephemeral:false});
  }
}
export async function handleEconomyRpgCommunityInteraction(interaction){
  if(!interaction.isChatInputCommand()||!["club","golem"].includes(interaction.commandName))return;
  try{
    const config=await getGuildRpgConfig(interaction.guildId);
    if(interaction.commandName==="club"){
      const activity=config.activities.clubs||{enabled:true};
      if(activity.enabled===false||!config.clubs.enabled)return replyEmbed(interaction, {content:"Los Clubs RPG están desactivados en este servidor.",ephemeral:true});
      await handleClub(interaction,interaction.options.getSubcommand(),config);
    }else{
      const activity=config.activities.golems||{enabled:true};
      if(activity.enabled===false||!config.golems.enabled)return replyEmbed(interaction, {content:"Los Gólems RPG están desactivados en este servidor.",ephemeral:true});
      await handleGolem(interaction,interaction.options.getSubcommand(),config);
    }
  }catch(error){await replyError(interaction,error,interaction.commandName.toUpperCase());}
}

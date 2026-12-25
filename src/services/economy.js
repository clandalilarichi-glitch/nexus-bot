import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getGlobalEconomyWallet, transferGlobalEconomyCoins, claimGlobalDailyReward, applyGlobalEconomyTransaction, purchaseGuildShopItem } from "../database/economy-rpg.js";

const DAILY_REWARD = 100;
const WEEKLY_MISSIONS = [
  { key: "fish_20", title: "Pescador de río", description: "Consigue 20 capturas pescando.", type: "fishing", target: 20, reward: 450 },
  { key: "mine_20", title: "A pico y pala", description: "Extrae 20 minerales en las minas.", type: "mining", target: 20, reward: 500 },
  { key: "explore_10", title: "Explorador", description: "Completa 10 expediciones de exploración.", type: "exploration", target: 10, reward: 550 },
  { key: "wood_20", title: "Leñador", description: "Recolecta 20 unidades de madera.", type: "woodcutting", target: 20, reward: 450 },
  { key: "craft_5", title: "Artesano", description: "Fabrica 5 objetos en el taller.", type: "crafting", target: 5, reward: 600 },
  { key: "trade_3", title: "Comerciante", description: "Completa 3 operaciones en el mercado.", type: "trading", target: 3, reward: 500 },
  { key: "pet_adventure_5", title: "Compañero aventurero", description: "Completa 5 aventuras con tu mascota.", type: "pet_adventure", target: 5, reward: 650 },
  { key: "profession_5", title: "Profesional", description: "Completa 5 turnos de profesión.", type: "profession_work", target: 5, reward: 500 }
];

function getMadridWeekKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const localDate = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  const day = (localDate.getUTCDay() + 6) % 7;
  localDate.setUTCDate(localDate.getUTCDate() - day);
  return localDate.toISOString().slice(0, 10);
}

async function ensureWeeklyMissions(guildId, weekKey) {
  await pool.query(
    `INSERT INTO economy_weekly_missions
     (guild_id, week_key, mission_key, title, description, mission_type, target, reward)
     SELECT $1, $2, mission_key, title, description, mission_type, target, reward
     FROM (VALUES
       ('fish_20','Pescador de río','Consigue 20 capturas pescando.','fishing',20,450),
       ('mine_20','A pico y pala','Extrae 20 minerales en las minas.','mining',20,500),
       ('explore_10','Explorador','Completa 10 expediciones de exploración.','exploration',10,550),
       ('wood_20','Leñador','Recolecta 20 unidades de madera.','woodcutting',20,450),
       ('craft_5','Artesano','Fabrica 5 objetos en el taller.','crafting',5,600),
       ('trade_3','Comerciante','Completa 3 operaciones en el mercado.','trading',3,500),
       ('pet_adventure_5','Compañero aventurero','Completa 5 aventuras con tu mascota.','pet_adventure',5,650),
       ('profession_5','Profesional','Completa 5 turnos de profesión.','profession_work',5,500)
     ) AS mission(mission_key,title,description,mission_type,target,reward)
     ON CONFLICT (guild_id, week_key, mission_key) DO NOTHING`,
    [guildId, weekKey]
  );
}

export async function recordWeeklyMissionProgress({ guildId, userId, type, amount = 1 }) {
  if (!guildId || !userId || !Number.isSafeInteger(amount) || amount <= 0) return;
  try {
    const weekKey = getMadridWeekKey();
    await ensureWeeklyMissions(guildId, weekKey);
    await pool.query(
      `INSERT INTO economy_mission_progress
       (guild_id, user_id, week_key, mission_key, progress, completed_at)
       SELECT $1::VARCHAR(20), $2::VARCHAR(20), $3::VARCHAR(10), mission_key,
              LEAST($4::BIGINT, target),
              CASE WHEN LEAST($4::BIGINT, target) >= target THEN NOW() ELSE NULL END
       FROM economy_weekly_missions
       WHERE guild_id = $6::VARCHAR(20)
         AND week_key = $3::VARCHAR(10)
         AND mission_type = $5::VARCHAR(30)
       ON CONFLICT (guild_id, user_id, week_key, mission_key)
       DO UPDATE SET
         progress = LEAST(
           (SELECT target FROM economy_weekly_missions
            WHERE guild_id=EXCLUDED.guild_id AND week_key=EXCLUDED.week_key
              AND mission_key=EXCLUDED.mission_key),
           economy_mission_progress.progress + EXCLUDED.progress),
         completed_at = CASE
           WHEN economy_mission_progress.progress + EXCLUDED.progress >=
             (SELECT target FROM economy_weekly_missions
              WHERE guild_id=EXCLUDED.guild_id AND week_key=EXCLUDED.week_key
                AND mission_key=EXCLUDED.mission_key)
           THEN COALESCE(economy_mission_progress.completed_at, NOW())
           ELSE economy_mission_progress.completed_at END,
         updated_at = NOW()`,
      [guildId, userId, weekKey, amount, type, guildId]
    );
    await recordRpgMissionProgress({ guildId, userId, type, amount });
  } catch (error) {
    console.error("[ECONOMÍA] No se pudo actualizar el progreso de misiones tras la operación principal:", error);
  }
}

function getMadridDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone:"Europe/Madrid",year:"numeric",month:"2-digit",day:"2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type,part.value]));
  return values.year+"-"+values.month+"-"+values.day;
}

function getRpgMissionCycleKey(type,date = new Date(),startsAt = null) {
  if(type==="daily") return getMadridDateKey(date);
  if(type==="weekly") return getMadridWeekKey(date);
  if(type==="event") {
    const start=startsAt?new Date(startsAt):null;
    return "event:"+((start&&!Number.isNaN(start.getTime()))?start.toISOString():"unknown");
  }
  return "once";
}

export async function recordRpgMissionProgress({guildId=null,userId,type,amount=1}) {
  if(!userId||typeof type!=="string"||!Number.isSafeInteger(amount)||amount<=0) return;
  await getGlobalEconomyWallet(userId);
  const dailyKey=getMadridDateKey();
  const weeklyKey=getMadridWeekKey();
  await pool.query(
    `INSERT INTO economy_user_missions(user_id,mission_key,cycle_key,progress,completed_at)
     SELECT $1::VARCHAR(20),m.mission_key,
       CASE m.mission_type
         WHEN 'daily' THEN $2::TEXT
         WHEN 'weekly' THEN $3::TEXT
         WHEN 'event' THEN 'event:' || to_char(m.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         ELSE 'once'
       END,
       LEAST($4::BIGINT,m.target),
       CASE WHEN LEAST($4::BIGINT,m.target)>=m.target THEN NOW() ELSE NULL END
     FROM economy_missions m
     WHERE m.active=TRUE AND m.objective_type=$5::VARCHAR(50)
       AND (COALESCE((m.metadata->>'premium_only')::boolean,FALSE)=FALSE OR EXISTS (SELECT 1 FROM guild_settings gs WHERE gs.guild_id=$6::VARCHAR(20) AND gs.premium_status='premium_permanent'))
       AND (m.starts_at IS NULL OR m.starts_at<=NOW())
       AND (m.ends_at IS NULL OR m.ends_at>=NOW())
     ON CONFLICT(user_id,mission_key,cycle_key) DO UPDATE SET
       progress=LEAST(
         (SELECT target FROM economy_missions WHERE mission_key=EXCLUDED.mission_key),
         economy_user_missions.progress+EXCLUDED.progress
       ),
       completed_at=CASE
         WHEN economy_user_missions.progress+EXCLUDED.progress >=
           (SELECT target FROM economy_missions WHERE mission_key=EXCLUDED.mission_key)
         THEN COALESCE(economy_user_missions.completed_at,NOW())
         ELSE economy_user_missions.completed_at END,
       updated_at=NOW()`,
    [userId,dailyKey,weeklyKey,amount,type,guildId]
  );
}

async function handleMissions(interaction) {
  const dailyKey=getMadridDateKey();
  const weeklyKey=getMadridWeekKey();
  const result=await pool.query(
    `SELECT m.mission_key,m.title,m.description,m.mission_type,m.target,m.reward_coins,m.reward_xp,m.reward_items,
            COALESCE(p.progress,0) AS progress,p.completed_at,p.claimed_at
     FROM economy_missions m
     LEFT JOIN economy_user_missions p ON p.user_id=$1 AND p.mission_key=m.mission_key
       AND p.cycle_key=CASE m.mission_type WHEN 'daily' THEN $2 WHEN 'weekly' THEN $3 WHEN 'event' THEN 'event:' || to_char(m.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE 'once' END
     WHERE m.active=TRUE AND (m.starts_at IS NULL OR m.starts_at<=NOW())
       AND (m.ends_at IS NULL OR m.ends_at>=NOW())
       AND (COALESCE((m.metadata->>'premium_only')::boolean,FALSE)=FALSE OR EXISTS (SELECT 1 FROM guild_settings gs WHERE gs.guild_id=$4 AND gs.premium_status='premium_permanent'))
       AND (COALESCE((m.metadata->>'secret')::boolean,FALSE)=FALSE OR COALESCE(p.progress,0)>=m.target)
       AND (COALESCE((m.metadata->>'secret')::boolean,FALSE)=FALSE OR COALESCE(p.progress,0)>=m.target)
     ORDER BY CASE m.mission_type WHEN 'daily' THEN 1 WHEN 'weekly' THEN 2 WHEN 'event' THEN 3 ELSE 4 END,m.title
     LIMIT 40`,
    [interaction.user.id,dailyKey,weeklyKey,interaction.guildId]
  );
  if(!result.rowCount){await replyEmbed(interaction, {content:"Todavía no hay misiones RPG activas. El catálogo se administra desde NEXUS CONTROL.",ephemeral:true});return;}
  const labels={daily:"Diaria",weekly:"Semanal",event:"Evento",story:"Historia",achievement:"Logro"};
  const lines=result.rows.map(m=>{
    const progress=Number(m.progress),target=Number(m.target);
    const status=m.claimed_at?"✅ Reclamada":progress>=target?"🏆 Completada · usa /missionclaim":"🔄 En progreso";
    const rewardItems=(Array.isArray(m.reward_items)?m.reward_items:[]).map(item=>Number(item.quantity)+" × "+item.item_key).join(", ");
    return "**"+m.title+"** · "+(labels[m.mission_type]||m.mission_type)+"\n"+m.description+
      "\nProgreso: **"+progress+"/"+target+"** · Recompensas: **"+Number(m.reward_coins).toLocaleString("es-ES")+" 🪙** + **"+Number(m.reward_xp)+" XP**"+
      (rewardItems?"\nObjetos: **"+rewardItems+"**":"")+
      "\nClave: `"+m.mission_key+"` · "+status;
  });
  await replyEmbed(interaction, {content:"**📜 Misiones y desafíos RPG**\nTu progreso es global entre servidores.\n\n"+lines.join("\n\n").slice(0,1850),ephemeral:true});
}

async function autocompleteMissionClaim(interaction) {
  const dailyKey=getMadridDateKey(),weeklyKey=getMadridWeekKey();
  const result=await pool.query(
    `SELECT m.mission_key,m.title,m.mission_type
     FROM economy_missions m
     JOIN economy_user_missions p ON p.mission_key=m.mission_key AND p.user_id=$1
       AND p.cycle_key=CASE m.mission_type WHEN 'daily' THEN $2 WHEN 'weekly' THEN $3 WHEN 'event' THEN 'event:' || to_char(m.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE 'once' END
     WHERE m.active=TRUE AND p.progress>=m.target AND p.claimed_at IS NULL
       AND (m.starts_at IS NULL OR m.starts_at<=NOW()) AND (m.ends_at IS NULL OR m.ends_at>=NOW())
       AND ($4='' OR m.title ILIKE $5 OR m.mission_key ILIKE $5)
       AND (COALESCE((m.metadata->>'premium_only')::boolean,FALSE)=FALSE OR EXISTS (SELECT 1 FROM guild_settings gs WHERE gs.guild_id=$6 AND gs.premium_status='premium_permanent'))
     ORDER BY m.title LIMIT 25`,
    [interaction.user.id,dailyKey,weeklyKey,String(interaction.options.getFocused()||"").trim(),"%"+String(interaction.options.getFocused()||"").trim()+"%",interaction.guildId]
  );
  await interaction.respond(result.rows.map(m=>({name:(m.title+" · "+m.mission_type).slice(0,100),value:m.mission_key})));
}

async function handleMissionClaim(interaction) {
  const missionKey=interaction.options.getString("mision",true);
  const client=await pool.connect();
  let mission;
  try {
    await getGlobalEconomyWallet(interaction.user.id);
    await client.query("BEGIN");
    const definition=await client.query("SELECT mission_key,mission_type,starts_at,metadata FROM economy_missions WHERE mission_key=$1 AND active=TRUE",[missionKey]);
    if(!definition.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Esa misión no está disponible.",ephemeral:true});return;}
    if(definition.rows[0].metadata?.premium_only){
      const premium=await client.query("SELECT 1 FROM guild_settings WHERE guild_id=$1 AND premium_status='premium_permanent'",[interaction.guildId]);
      if(!premium.rowCount){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Este logro o desafío requiere NEXUS BOT PREMIUM.",ephemeral:true});return;}
    }
    const cycleKey=getRpgMissionCycleKey(definition.rows[0].mission_type,new Date(),definition.rows[0].starts_at);
    await client.query(
      "INSERT INTO economy_user_missions(user_id,mission_key,cycle_key) VALUES($1,$2,$3) ON CONFLICT(user_id,mission_key,cycle_key) DO NOTHING",
      [interaction.user.id,missionKey,cycleKey]
    );
    const result=await client.query(
      `SELECT m.title,m.mission_type,m.target,m.reward_coins,m.reward_xp,m.reward_items,m.metadata,m.starts_at,m.ends_at,
              p.progress,p.claimed_at
       FROM economy_missions m JOIN economy_user_missions p ON p.mission_key=m.mission_key
       WHERE p.user_id=$1 AND p.mission_key=$2 AND p.cycle_key=$3
       FOR UPDATE OF p`,
      [interaction.user.id,missionKey,cycleKey]
    );
    mission=result.rows[0];
    if(!mission||(!mission.starts_at&&mission.mission_type==="event")||Number(mission?.progress||0)<Number(mission?.target||0)){
      await client.query("ROLLBACK");
      await replyEmbed(interaction, {content:"Todavía no has completado esa misión o no está disponible.",ephemeral:true});return;
    }
    const now=Date.now();
    if((mission.starts_at&&new Date(mission.starts_at).getTime()>now)||(mission.ends_at&&new Date(mission.ends_at).getTime()<now)){
      await client.query("ROLLBACK");await replyEmbed(interaction, {content:"El periodo de esta misión ha terminado o aún no ha comenzado.",ephemeral:true});return;
    }
    if(mission.claimed_at){await client.query("ROLLBACK");await replyEmbed(interaction, {content:"Ya has reclamado esta recompensa.",ephemeral:true});return;}
    const coins=Number(mission.reward_coins||0),xp=Number(mission.reward_xp||0);
    let balance=null;
    if(coins>0){
      const idempotencyKey="rpgmission:"+interaction.user.id+":"+missionKey+":"+cycleKey;
      const wallet=await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE",[interaction.user.id]);
      if(!wallet.rowCount) throw new Error("No existe el monedero global del usuario.");
      const duplicate=await client.query(
        "SELECT balance_after FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2",
        [interaction.user.id,idempotencyKey]
      );
      if(duplicate.rowCount){
        balance=Number(duplicate.rows[0].balance_after);
      } else {
        const current=Number(wallet.rows[0].balance);
        const next=current+coins;
        if(!Number.isSafeInteger(next)) throw new Error("La recompensa supera el límite de saldo permitido.");
        await client.query(
          "INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES($1,$2,$3,'rpg_mission_reward',$4,$5,$6::jsonb)",
          [interaction.user.id,coins,next,interaction.guildId,idempotencyKey,JSON.stringify({missionKey,cycleKey})]
        );
        await client.query(
          "UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",
          [interaction.user.id,next,coins]
        );
        balance=next;
      }
    }
    if(xp>0) await client.query(
      "UPDATE economy_profiles SET xp=xp+$2,level=GREATEST(1,FLOOR(SQRT((xp+$2)::numeric/100)::numeric)::integer+1),updated_at=NOW() WHERE user_id=$1",
      [interaction.user.id,xp]
    );
    for(const reward of (Array.isArray(mission.reward_items)?mission.reward_items:[])){
      await client.query(
        "INSERT INTO economy_global_inventory(user_id,item_key,quantity) VALUES($1,$2,$3) ON CONFLICT(user_id,item_key) DO UPDATE SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()",
        [interaction.user.id,reward.item_key,reward.quantity]
      );
    }
    const titleReward=String(mission.metadata?.title_reward||"").trim();
    if(titleReward){
      await client.query(
        `INSERT INTO economy_user_titles(user_id,title_key,title,source_mission_key)
         VALUES($1,$2,$3,$4) ON CONFLICT(user_id,title_key) DO NOTHING`,
        [interaction.user.id,String(mission.metadata?.title_key||missionKey),titleReward,missionKey]
      );
    }
    await client.query("UPDATE economy_user_missions SET claimed_at=NOW(),updated_at=NOW() WHERE user_id=$1 AND mission_key=$2 AND cycle_key=$3",[interaction.user.id,missionKey,cycleKey]);
    await client.query("COMMIT");
    const wallet=await getGlobalEconomyWallet(interaction.user.id);
    const rewardItems=(Array.isArray(mission.reward_items)?mission.reward_items:[]).map(x=>x.quantity+" × "+x.item_key).join(", ");
    await replyEmbed(interaction, {
      content:"🏆 Has reclamado **"+mission.title+"**.\\nRecompensa: **"+coins.toLocaleString("es-ES")+" 🪙** · **"+xp+" XP**"+(rewardItems?" · "+rewardItems:"")+(titleReward?" · Título: **"+titleReward+"**":"")+"\\nSaldo global: **"+Number(balance??wallet.balance).toLocaleString("es-ES")+" 🪙**.",
      ephemeral:true
    });
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { client.release(); }
}
async function handleShop(interaction) {
  const result = await pool.query(
    `SELECT item_key, name, description, category, price, stock
     FROM economy_shop_items
     WHERE guild_id=$1 AND active=TRUE AND (weekly_only=FALSE OR stock IS NULL OR stock > 0)
     ORDER BY category, price, name`,
    [interaction.guildId]
  );
  if (!result.rowCount) {
    await replyEmbed(interaction, {
      content: "La tienda todavía no tiene artículos disponibles. El administrador podrá añadir roles, objetos, experiencia, personalización, packs y artículos semanales desde NEXUS CONTROL.",
      ephemeral: true
    });
    return;
  }
  const lines = result.rows.map(item =>
    "`" + item.item_key + "` · **" + item.name + "** — " +
    Number(item.price).toLocaleString("es-ES") + " 🪙" +
    (item.stock === null ? "" : " · Existencias: " + item.stock) +
    (item.description ? "\\n" + item.description : "")
  );
  await replyEmbed(interaction, {
    content: "**Tienda de la comunidad**\\nCompra con `/buy articulo cantidad`.\\n\\n" + lines.join("\\n\\n"),
    ephemeral: true
  });
}

async function handleBuy(interaction) {
  const itemKey = interaction.options.getString("articulo", true);
  const quantity = interaction.options.getInteger("cantidad") ?? 1;
  const purchase = await purchaseGuildShopItem({
    guildId: interaction.guildId,
    userId: interaction.user.id,
    itemKey,
    quantity,
    idempotencyKey: "shop:" + interaction.id
  });
  if (!purchase.success) {
    const message = purchase.reason === "item_not_found"
      ? "No encuentro ese artículo. Consulta /shop para ver los disponibles."
      : purchase.reason === "out_of_stock"
        ? "No quedan suficientes unidades de ese artículo."
        : "No tienes suficientes monedas globales. Necesitas **" +
          Number(purchase.total).toLocaleString("es-ES") + " 🪙** y tienes **" +
          Number(purchase.balance).toLocaleString("es-ES") + " 🪙**.";
    await replyEmbed(interaction, { content: message, ephemeral: true });
    return;
  }
  await replyEmbed(interaction, {
    content: "¡Compra realizada! Has adquirido **" + purchase.quantity + " × " + purchase.name +
      "** por **" + purchase.total.toLocaleString("es-ES") + " 🪙**.\nTu saldo global: **" +
      purchase.balance.toLocaleString("es-ES") + " 🪙**. Consulta `/inventory`.",
    ephemeral: true
  });
}

async function handleInventory(interaction) {
  const [result,tools] = await Promise.all([
    pool.query(
      "SELECT i.item_key,i.quantity,e.name,e.description,e.item_type,e.rarity FROM economy_global_inventory i JOIN economy_items e ON e.item_key=i.item_key WHERE i.user_id=$1 AND i.quantity>0 ORDER BY e.item_type,e.rarity,e.name",
      [interaction.user.id]
    ),
    pool.query(
      `SELECT i.item_key,i.name,i.rarity,COUNT(ii.instance_id)::integer AS quantity,
              MIN(ii.durability) AS min_durability,MAX(ii.max_durability) AS max_durability,
              MAX(ii.upgrade_level)::integer AS upgrade_level
       FROM economy_item_instances ii
       JOIN economy_items i ON i.item_key=ii.item_key
       WHERE ii.user_id=$1 AND ii.market_listing_id IS NULL AND i.item_type='tool'
       GROUP BY i.item_key,i.name,i.rarity
       ORDER BY i.rarity,i.name`,
      [interaction.user.id]
    )
  ]);
  if (!result.rowCount && !tools.rowCount) {
    await replyEmbed(interaction, { content: "Tu inventario global está vacío. Puedes conseguir artículos en las tiendas o mediante actividades RPG.", ephemeral: true });
    return;
  }
  const lines = result.rows.map(item =>
    "• **" + item.name + "** × " + item.quantity + " · " + item.rarity + " · " + item.item_key
  );
  const toolLines = tools.rows.map(tool =>
    "🔧 **" + tool.name + "** × " + tool.quantity + " · " + tool.rarity +
    " · Nivel " + Number(tool.upgrade_level || 0) +
    (tool.min_durability===null ? "" : " · Durabilidad mínima " + tool.min_durability + "/" + tool.max_durability)
  );
  const sections=[];
  if(lines.length) sections.push("**Objetos y materiales**\n"+lines.join("\n"));
  if(toolLines.length) sections.push("**Herramientas**\n"+toolLines.join("\n"));
  await replyEmbed(interaction, { content: "**Tu inventario global**\n\n" + sections.join("\n\n"), ephemeral: true });
}

const ACTIVITY_CONFIG = {
  work: { cooldownMs: 60 * 60 * 1000, minReward: 80, maxReward: 140, successChance: 1 },
  crime: { cooldownMs: 2 * 60 * 60 * 1000, minReward: 150, maxReward: 300, successChance: 0.45, minFine: 50, maxFine: 100 },
  slut: { cooldownMs: 60 * 60 * 1000, minReward: 40, maxReward: 120, successChance: 0.5 }
};

const DEFAULT_ACTIVITY_MESSAGES = {
  work: {
    success: [
      "💼 {user}, jornada completada. Has ganado {amount} 🪙. Saldo: {balance} 🪙.",
      "🛠️ ¡Buen trabajo, {user}! Tu esfuerzo vale {amount} 🪙. Ahora tienes {balance} 🪙.",
      "📦 {user}, has terminado el turno y cobrado {amount} 🪙. Saldo total: {balance} 🪙.",
      "☕ Nómina lista para {user}: +{amount} 🪙. Tu monedero tiene {balance} 🪙.",
      "⭐ {user}, hoy has cumplido. Recibes {amount} 🪙 y te quedas con {balance} 🪙."
    ],
    failure: [
      "😓 {user}, hoy no ha salido el trabajo. Vuelve a intentarlo más tarde.",
      "📉 Mala jornada, {user}. Esta vez te vas sin cobrar.",
      "🧰 {user}, el turno ha sido complicado y no has conseguido recompensa.",
      "🌧️ Hoy no era tu día, {user}. No has ganado monedas.",
      "🕒 {user}, has terminado la jornada, pero esta vez no hay paga extra."
    ]
  },
  crime: {
    success: [
      "🕶️ {user}, ¡el golpe ha salido perfecto! Te llevas {amount} 🪙. Saldo: {balance} 🪙.",
      "💰 ¡Botín conseguido, {user}! Has ganado {amount} 🪙. Ahora tienes {balance} 🪙.",
      "🚗 {user}, has conseguido escapar con {amount} 🪙. Tu saldo es {balance} 🪙.",
      "🎯 Operación exitosa: {user} consigue {amount} 🪙. Saldo actual: {balance} 🪙.",
      "🥷 Nadie te ha detenido, {user}. Has conseguido {amount} 🪙."
    ],
    failure: [
      "🚨 {user}, te han descubierto y pagas {fine} 🪙 de multa. Saldo: {balance} 🪙.",
      "👮 ¡Alto ahí, {user}! La operación ha fallado. Multa: {fine} 🪙.",
      "🚔 {user}, la policía ha frustrado el golpe. Pierdes {fine} 🪙.",
      "📛 Mala suerte, {user}: te han pillado y la multa asciende a {fine} 🪙.",
      "⛓️ {user}, el plan salió mal. Has pagado {fine} 🪙 y te quedan {balance} 🪙."
    ]
  },
  slut: {
    success: [
      "🎉 {user}, ¡tu aventura ha salido genial! Ganas {amount} 🪙. Saldo: {balance} 🪙.",
      "🍀 Día de suerte para {user}: +{amount} 🪙. Ahora tienes {balance} 🪙.",
      "✨ {user}, has triunfado en tu actividad y recibes {amount} 🪙.",
      "🎊 ¡Premio para {user}! Has conseguido {amount} 🪙. Saldo: {balance} 🪙.",
      "🌟 {user}, la suerte está de tu lado. Te llevas {amount} 🪙."
    ],
    failure: [
      "😅 {user}, esta vez la suerte no te ha acompañado. ¡Otra será!",
      "🙈 Vaya, {user}... hoy no has conseguido monedas.",
      "🍂 No ha sido tu día, {user}. Esta aventura no da recompensa.",
      "🤷 {user}, el resultado no ha sido el esperado. No ganas monedas esta vez.",
      "🎭 Final inesperado para {user}: hoy te quedas sin premio."
    ]
  }
};

function pickActivityMessage(value, fallback) {
  const messages = Array.isArray(value) ? value : (typeof value === "string" ? [value] : []);
  const valid = messages.filter(message => typeof message === "string" && message.trim());
  const choices = valid.length ? valid : fallback;
  return choices[Math.floor(Math.random() * choices.length)];
}

function renderActivityMessage(template, values) {
  return String(template || "")
    .replaceAll("{user}", values.user)
    .replaceAll("{amount}", Number(values.amount || 0).toLocaleString("es-ES"))
    .replaceAll("{fine}", Number(values.fine || 0).toLocaleString("es-ES"))
    .replaceAll("{balance}", Number(values.balance || 0).toLocaleString("es-ES"))
    .replaceAll("{cooldown}", values.cooldown || "");
}

async function handleEconomyActivity(interaction, command) {
  // Acknowledge the interaction before database work and mission updates.
  await interaction.deferReply();
  const config = ACTIVITY_CONFIG[command];
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2) ON CONFLICT (guild_id,user_id) DO NOTHING",
      [interaction.guildId, interaction.user.id]
    );
    const walletResult = await getGlobalEconomyWallet(interaction.user.id);
    const balanceBefore = walletResult.balance;
    const previous = await client.query(
      "SELECT claimed_at FROM economy_claims WHERE guild_id=$1 AND user_id=$2 AND claim_type=$3 ORDER BY claimed_at DESC LIMIT 1",
      [interaction.guildId, interaction.user.id, command]
    );
    const lastAttempt = previous.rows[0]?.claimed_at ? new Date(previous.rows[0].claimed_at) : null;
    const nextAttempt = lastAttempt ? new Date(lastAttempt.getTime() + config.cooldownMs) : null;
    if (nextAttempt && nextAttempt > new Date()) {
      await client.query("ROLLBACK");
      await editReplyEmbed(interaction, {
        content: "Todavía no puedes volver a usar este comando. Podrás intentarlo <t:" + Math.floor(nextAttempt.getTime() / 1000) + ":R>."
      });
      return;
    }

    const success = Math.random() < config.successChance;
    const reward = success ? Math.floor(Math.random() * (config.maxReward - config.minReward + 1)) + config.minReward : 0;
    const requestedFine = command === "crime" && !success
      ? Math.floor(Math.random() * (config.maxFine - config.minFine + 1)) + config.minFine
      : 0;
    const fine = Math.min(balanceBefore, requestedFine);
    const delta = reward - fine;
    const balanceAfter = balanceBefore + delta;
    if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw new Error("Saldo de actividad no válido.");

    const claimKey = "activity:" + interaction.id;
    await client.query(
      "INSERT INTO economy_claims (guild_id,user_id,claim_type,claim_key,reward_amount) VALUES ($1,$2,$3,$4,$5)",
      [interaction.guildId, interaction.user.id, command, claimKey, reward]
    );
    let finalBalance = balanceBefore;
    if (delta !== 0) {
      const globalResult = await applyGlobalEconomyTransaction({
        userId: interaction.user.id,
        amount: delta,
        transactionType: command + (success ? "_reward" : "_fine"),
        idempotencyKey: command + ":" + interaction.id,
        sourceGuildId: interaction.guildId,
        metadata: { command, success, reward, fine }
      });
      if (!globalResult.success) throw new Error("No se pudo actualizar el monedero global.");
      finalBalance = globalResult.balance;
    }
    const settings = await client.query(
      "SELECT settings->'activities' AS activities FROM economy_settings WHERE guild_id=$1",
      [interaction.guildId]
    );
    const custom = settings.rows[0]?.activities?.[command] || {};
    const template = success
      ? pickActivityMessage(custom.success, DEFAULT_ACTIVITY_MESSAGES[command].success)
      : pickActivityMessage(custom.failure, DEFAULT_ACTIVITY_MESSAGES[command].failure);
    result = { success, reward, fine, balance: finalBalance, template };
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  if (command === "work" && result.success) {
    await recordWeeklyMissionProgress({
      guildId: interaction.guildId, userId: interaction.user.id, type: "profession_work"
    });
  }
  await editReplyEmbed(interaction, {
    content: renderActivityMessage(result.template, {
      user: interaction.user.toString(),
      amount: result.reward,
      fine: result.fine,
      balance: result.balance,
      cooldown: Math.round(config.cooldownMs / 60000) + " minutos"
    }),
    allowedMentions: { users: [interaction.user.id] }
  });
}

const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const economyCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("balance")
    .setDescription("Consulta tu saldo de monedas o el de otro miembro.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro que quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("daily")
    .setDescription("Recoge tu recompensa diaria de monedas.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("missions")
    .setDescription("Consulta tus misiones semanales y su progreso.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("missionclaim")
    .setDescription("Reclama la recompensa de una misión completada.")
    .addStringOption(option => option.setName("mision").setDescription("Misión RPG que quieres reclamar.").setRequired(true).setAutocomplete(true))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("shop")
    .setDescription("Consulta los artículos disponibles en la tienda.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("buy")
    .setDescription("Compra un artículo de la tienda con tus monedas.")
    .addStringOption(option => option.setName("articulo").setDescription("Clave del artículo que quieres comprar.").setRequired(true))
    .addIntegerOption(option => option.setName("cantidad").setDescription("Unidades que quieres comprar.").setMinValue(1).setMaxValue(25).setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("inventory")
    .setDescription("Consulta los artículos que tienes guardados.")
    .toJSON(),
  new SlashCommandBuilder().setName("work").setDescription("Realiza una jornada de trabajo y gana monedas.").toJSON(),
  new SlashCommandBuilder().setName("crime").setDescription("Intenta conseguir monedas con un golpe arriesgado.").toJSON(),
  new SlashCommandBuilder().setName("slut").setDescription("Participa en una actividad de humor y gana monedas.").toJSON(),
  new SlashCommandBuilder()
    .setName("pay")
    .setDescription("Transfiere monedas a otro miembro del servidor.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro que recibirá las monedas.").setRequired(true))
    .addIntegerOption(option => option.setName("cantidad").setDescription("Cantidad de monedas que quieres enviar.").setMinValue(1).setRequired(true))
    .toJSON()
];

async function handleBalance(interaction) {
  const target = interaction.options.getUser("usuario") ?? interaction.user;
  const wallet = await getGlobalEconomyWallet(target.id);
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: "Monedero global de " + target.username, iconURL: target.displayAvatarURL() })
    .setDescription("**" + wallet.balance.toLocaleString("es-ES") + " 🪙**")
    .addFields(
      { name: "En banco", value: wallet.bank_balance.toLocaleString("es-ES") + " 🪙", inline: true },
      { name: "Nivel / XP", value: wallet.level.toLocaleString("es-ES") + " / " + wallet.xp.toLocaleString("es-ES"), inline: true },
      { name: "Total ganado", value: wallet.lifetime_earned.toLocaleString("es-ES") + " 🪙", inline: true },
      { name: "Total gastado", value: wallet.lifetime_spent.toLocaleString("es-ES") + " 🪙", inline: true }
    );
  await replyEmbed(interaction, { embeds: [embed], ephemeral: target.id !== interaction.user.id });
}

async function claimDaily(guildId, userId, interactionId, sourceGuildId) {
  return claimGlobalDailyReward({
    userId,
    reward: DAILY_REWARD,
    cooldownHours: 24,
    idempotencyKey: "daily:" + interactionId,
    sourceGuildId
  });
}

async function handlePay(interaction) {
  const recipient = interaction.options.getUser("usuario", true);
  const amount = interaction.options.getInteger("cantidad", true);
  if (recipient.bot) {
    await replyEmbed(interaction, { content: "No puedes transferir monedas a un bot.", ephemeral: true });
    return;
  }
  if (recipient.id === interaction.user.id) {
    await replyEmbed(interaction, { content: "No puedes transferirte monedas a ti mismo.", ephemeral: true });
    return;
  }
  const result = await transferGlobalEconomyCoins({
    fromUserId: interaction.user.id,
    toUserId: recipient.id,
    amount,
    sourceGuildId: interaction.guildId,
    idempotencyKey: "pay:" + interaction.id
  });
  if (!result.success) {
    const message = result.reason === "insufficient_funds"
      ? "No tienes suficientes monedas. Tu saldo actual es **" + result.balance.toLocaleString("es-ES") + " 🪙**."
      : "La cantidad no es válida para esta transferencia.";
    await replyEmbed(interaction, { content: message, ephemeral: true });
    return;
  }
  await replyEmbed(interaction, {
    content: "Has transferido **" + amount.toLocaleString("es-ES") + " 🪙** a " + recipient.toString() +
      ". Tu nuevo saldo global es **" + result.senderBalance.toLocaleString("es-ES") + " 🪙**.",
    allowedMentions: { users: [recipient.id] }
  });
}

async function handleDaily(interaction) {
  const result = await claimDaily(interaction.guildId, interaction.user.id, interaction.id, interaction.guildId);
  if (!result.success) {
    const timestamp = Math.floor(result.nextClaimAt.getTime() / 1000);
    await replyEmbed(interaction, {
      content: "Ya has recogido tu recompensa diaria. Podrás volver a reclamarla <t:" + timestamp + ":R>.",
      ephemeral: true
    });
    return;
  }
  await recordWeeklyMissionProgress({ guildId: interaction.guildId, userId: interaction.user.id, type: "daily" });
  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle("¡Recompensa diaria recogida!")
    .setDescription("Has recibido **" + DAILY_REWARD.toLocaleString("es-ES") + " 🪙**.\nTu saldo ahora es **" + result.balance.toLocaleString("es-ES") + " 🪙**.")
    .setFooter({ text: "Puedes volver a recogerla dentro de 24 horas." });
  await replyEmbed(interaction, { embeds: [embed], ephemeral: false });
}

export async function handleEconomyInteraction(interaction) {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === "missionclaim") await autocompleteMissionClaim(interaction);
    return;
  }
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (!["balance", "daily", "pay", "missions", "missionclaim", "shop", "buy", "inventory", "work", "crime", "slut"].includes(interaction.commandName)) return;
  try {
    if (interaction.commandName === "balance") await handleBalance(interaction);
    else if (interaction.commandName === "daily") await handleDaily(interaction);
    else if (interaction.commandName === "pay") await handlePay(interaction);
    else if (["work", "crime", "slut"].includes(interaction.commandName)) await handleEconomyActivity(interaction, interaction.commandName);
    else if (interaction.commandName === "missions") await handleMissions(interaction);
    else if (interaction.commandName === "missionclaim") await handleMissionClaim(interaction);
    else if (interaction.commandName === "shop") await handleShop(interaction);
    else if (interaction.commandName === "buy") await handleBuy(interaction);
    else await handleInventory(interaction);
  } catch (error) {
    console.error("[ECONOMÍA] Error procesando comando:", error);
    const message = "No se pudo completar la operación de Economía. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) {
      await followUpEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    } else {
      await replyEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    }
  }
}

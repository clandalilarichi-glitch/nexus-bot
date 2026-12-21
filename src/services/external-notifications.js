import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { env } from "../config/env.js";

let processing=false;
const MAX_FEED_BYTES=1_000_000;
const MAX_ITEMS=20;

function endpoint(){
  if(!env.controlStatsUrl||!env.botStatsSecret)return null;
  try{
    const url=new URL(env.controlStatsUrl);
    if(!url.pathname.endsWith("/api/internal/bot-stats"))return null;
    url.pathname=url.pathname.slice(0,-"/api/internal/bot-stats".length)+"/api/internal/external-notifications-config";
    url.search="";url.hash="";
    return url.toString();
  }catch{return null;}
}

export async function syncExternalNotificationsConfigurations(client){
  const url=endpoint();if(!url)return {skipped:true};
  try{
    const response=await fetch(url,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
    const data=await response.json();
    if(!Array.isArray(data?.configs))throw new Error("Configuraciones de notificaciones no válidas.");
    let applied=0;
    for(const item of data.configs){
      if(!/^[0-9]{17,20}$/.test(item?.guildId||"")||!item.config||!Array.isArray(item.config.sources)||!item.updatedAt)continue;
      if(client&&!client.guilds.cache.has(item.guildId))continue;
      const result=await pool.query(`
        INSERT INTO external_notifications_settings (guild_id,enabled,sources,control_updated_at,updated_at)
        VALUES ($1,$2,$3::jsonb,$4,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          enabled=EXCLUDED.enabled,sources=EXCLUDED.sources,
          control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()
        WHERE external_notifications_settings.control_updated_at IS NULL
           OR external_notifications_settings.control_updated_at < EXCLUDED.control_updated_at
        RETURNING guild_id
      `,[item.guildId,item.config.enabled===true,JSON.stringify(item.config.sources),item.updatedAt]);
      if(result.rowCount)applied++;
    }
    if(applied)console.log("[NOTIFICACIONES EXTERNAS] Configuraciones sincronizadas: "+applied+" servidor(es).");
    return {success:true,applied};
  }catch(error){
    console.error("[NOTIFICACIONES EXTERNAS] Error sincronizando NEXUS CONTROL:",error);
    return {success:false};
  }
}

function isPublicAddress(address){
  const version=isIP(address);
  if(version===4){
    const [a,b,c]=address.split(".").map(Number);
    if(a===0||a===10||a===127||a>=224)return false;
    if(a===100&&b>=64&&b<=127)return false;
    if(a===169&&b===254)return false;
    if(a===172&&b>=16&&b<=31)return false;
    if(a===192&&(b===168||b===0))return false;
    if(a===198&&(b===18||b===19||b===51))return false;
    if(a===203&&b===0&&c===113)return false;
    return true;
  }
  if(version===6){
    const value=address.toLowerCase();
    if(value.startsWith("::ffff:")||value==="::"||value==="::1")return false;
    if(!/^[23]/.test(value)||value.startsWith("2001:db8:")||value.startsWith("2001:10:"))return false;
    return true;
  }
  return false;
}

async function resolveFeedUrl(raw){
  const url=new URL(raw);
  const sensitiveParameter=[...url.searchParams.keys()].some(key=>/(?:token|api[_-]?key|secret|auth|signature|access[_-]?token)/i.test(key));
  if(url.protocol!=="https:"||url.username||url.password||(url.port&&url.port!=="443")||sensitiveParameter)throw new Error("El feed debe utilizar HTTPS público y no puede contener credenciales.");
  const host=url.hostname.toLowerCase();
  if(!host||host==="localhost"||host.endsWith(".localhost")||host.endsWith(".local")||host.endsWith(".internal")||isIP(host))throw new Error("El feed no puede apuntar a una dirección local o IP directa.");
  const addresses=await lookup(host,{all:true,verbatim:true});
  if(!addresses.length||addresses.some(item=>!isPublicAddress(item.address)))throw new Error("El feed resuelve a una dirección no pública.");
  return {url,address:addresses[0]};
}

async function fetchFeed(rawUrl){
  const endpoint=await resolveFeedUrl(rawUrl);
  return new Promise((resolve,reject)=>{
    const request=https.request(endpoint.url,{
      method:"GET",timeout:12000,servername:endpoint.url.hostname,rejectUnauthorized:true,
      headers:{"User-Agent":"NEXUS-BOT-External-Notifications/1.0","Accept":"application/atom+xml, application/rss+xml, application/xml, text/xml"},
      lookup:(_hostname,options,callback)=>{
        if(options?.all)callback(null,[endpoint.address]);
        else callback(null,endpoint.address.address,endpoint.address.family);
      }
    },response=>{
      if((response.statusCode||0)<200||(response.statusCode||0)>=300){response.resume();reject(new Error("El feed respondió HTTP "+response.statusCode));return;}
      let body="",bytes=0;
      response.setEncoding("utf8");
      response.on("data",chunk=>{
        bytes+=Buffer.byteLength(chunk,"utf8");
        if(bytes>MAX_FEED_BYTES){request.destroy(new Error("El feed supera el límite de 1 MB."));return;}
        body+=chunk;
      });
      response.on("end",()=>resolve(body));
    });
    request.once("timeout",()=>request.destroy(new Error("Tiempo de espera agotado al consultar el feed.")));
    request.once("error",reject);
    request.end();
  });
}

function decodeXml(value){
  return String(value||"").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1")
    .replace(/<[^>]+>/g," ")
    .replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">")
    .replace(/&quot;/g,'"').replace(/&apos;/g,"'")
    .replace(/&#(\d+);/g,(_match,code)=>String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi,(_match,code)=>String.fromCodePoint(parseInt(code,16)))
    .replace(/\s+/g," ").trim();
}

function tag(block,name){
  const safeName=name.replace(/[^a-z0-9:]/gi,"");
  const match=block.match(new RegExp("<"+safeName+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+safeName+">","i"));
  return match?decodeXml(match[1]):"";
}

function parseFeed(xml){
  const blocks=[...xml.matchAll(/<entry\b[\s\S]*?<\/entry>/gi)].map(match=>({block:match[0],atom:true}));
  if(!blocks.length)blocks.push(...[...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map(match=>({block:match[0],atom:false})));
  return blocks.slice(0,MAX_ITEMS).map(({block,atom})=>{
    const link=atom?(block.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1]||tag(block,"link")):tag(block,"link");
    const id=tag(block,"yt:videoId")||tag(block,"guid")||tag(block,"id")||link||tag(block,"title");
    return {id:String(id).slice(0,500),title:tag(block,"title").slice(0,300),url:String(link||"").slice(0,1000),published:tag(block,"published")||tag(block,"pubDate")||tag(block,"updated")};
  }).filter(item=>item.id&&item.url.startsWith("https://"));
}

function render(value,source,item){
  return String(value||"")
    .replaceAll("{creator}",String(source.name||source.creator||source.platform))
    .replaceAll("{title}",item.title||"Nuevo contenido")
    .replaceAll("{url}",item.url)
    .replaceAll("{platform}",String(source.platform||""))
    .slice(0,4000);
}

async function sendNotification(guild,source,item){
  const channel=await guild.channels.fetch(source.channel_id).catch(()=>null);
  if(!channel?.isTextBased()||channel.isDMBased())throw new Error("El canal de notificaciones no existe o no es un canal de texto.");
  const title=render(source.message_title||"Nueva publicación",source,item).slice(0,256);
  const description=render(source.message_description||"**{creator}** ha publicado contenido nuevo: {title}\n{url}",source,item);
  const embed=new EmbedBuilder().setColor(0x397ce2).setTitle(title).setDescription(description).setURL(item.url).setTimestamp(item.published&&Number.isFinite(Date.parse(item.published))?new Date(item.published):new Date()).setFooter({text:"NEXUS BOT · Notificaciones externas"});
  const roleId=source.role_id||null;
  await channel.send({
    content:roleId?"<@&"+roleId+">":undefined,
    embeds:[embed],
    allowedMentions:roleId?{parse:[],roles:[roleId]}:{parse:[]}
  });
}

async function processSource(client,guild,source){
  if(!source?.enabled||!source.id||!source.feed_url||!source.channel_id)return;
  const xml=await fetchFeed(source.feed_url);
  const items=parseFeed(xml);
  const state=await pool.query(
    "INSERT INTO external_notifications_source_state (guild_id,source_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING source_id",
    [guild.id,source.id]
  );
  if(state.rowCount){
    for(const item of items)await pool.query(
      "INSERT INTO external_notifications_deliveries (guild_id,source_id,item_id,status,attempts) VALUES ($1,$2,$3,'baseline',0) ON CONFLICT DO NOTHING",
      [guild.id,source.id,item.id]
    );
    return;
  }
  await pool.query("UPDATE external_notifications_source_state SET last_checked_at=NOW() WHERE guild_id=$1 AND source_id=$2",[guild.id,source.id]);
  if(!items.length)return;
  for(const item of items.reverse()){
    const claim=await pool.query(`
      INSERT INTO external_notifications_deliveries (guild_id,source_id,item_id,status,attempts)
      VALUES ($1,$2,$3,'pending',1)
      ON CONFLICT (guild_id,source_id,item_id) DO UPDATE SET status='pending',attempts=external_notifications_deliveries.attempts+1,last_error=NULL
      WHERE external_notifications_deliveries.attempts<3 AND (
        external_notifications_deliveries.status='failed' OR
        (external_notifications_deliveries.status='pending' AND external_notifications_deliveries.created_at<NOW()-INTERVAL '15 minutes')
      )
      RETURNING item_id
    `,[guild.id,source.id,item.id]);
    if(!claim.rowCount)continue;
    try{
      await sendNotification(guild,source,item);
      await pool.query("UPDATE external_notifications_deliveries SET status='delivered',delivered_at=NOW(),last_error=NULL WHERE guild_id=$1 AND source_id=$2 AND item_id=$3",[guild.id,source.id,item.id]);
    }catch(error){
      await pool.query("UPDATE external_notifications_deliveries SET status='failed',last_error=$4 WHERE guild_id=$1 AND source_id=$2 AND item_id=$3",[guild.id,source.id,item.id,String(error?.message||"Error").slice(0,1000)]).catch(()=>null);
      console.warn("[NOTIFICACIONES EXTERNAS] Falló entrega en "+guild.id+":",error?.message||error);
    }
  }
}

export async function processExternalNotifications(client){
  if(processing||!client)return {skipped:true};
  processing=true;
  let processed=0;
  try{
    const result=await pool.query("SELECT guild_id,sources FROM external_notifications_settings WHERE enabled=TRUE");
    for(const row of result.rows){
      const guild=client.guilds.cache.get(row.guild_id);
      if(!guild)continue;
      const sources=Array.isArray(row.sources)?row.sources:[];
      for(const source of sources.filter(item=>item?.enabled===true)){
        try{await processSource(client,guild,source);processed++;}
        catch(error){console.warn("[NOTIFICACIONES EXTERNAS] No se pudo consultar la fuente "+(source?.name||source?.id)+":",error?.message||error);}
      }
    }
    await pool.query("DELETE FROM external_notifications_deliveries WHERE created_at < NOW()-INTERVAL '90 days'");
    await pool.query("DELETE FROM external_notifications_source_state WHERE last_checked_at < NOW()-INTERVAL '90 days'");
    return {processed};
  }finally{processing=false;}
}

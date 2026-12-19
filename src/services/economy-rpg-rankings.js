import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

const CATEGORIES=[
  {name:"Nivel y experiencia",value:"level"},
  {name:"Monedero global",value:"coins"},
  {name:"Mascotas",value:"pets"},
  {name:"Clubs",value:"clubs"},
  {name:"Jefes derrotados",value:"bosses"}
];

export const economyRpgRankingCommandDefinitions=[
  new SlashCommandBuilder().setName("rpgrank").setDescription("Consulta las clasificaciones globales del mundo RPG.")
    .addStringOption(o=>o.setName("categoria").setDescription("Clasificación que quieres consultar.").setRequired(true).addChoices(...CATEGORIES))
    .toJSON()
];

function medal(index){return index===0?"🥇":index===1?"🥈":index===2?"🥉":String(index+1)+". ";}

async function getRanking(category) {
  if(category==="level"){
    const r=await pool.query("SELECT user_id,level,xp FROM economy_profiles ORDER BY level DESC,xp DESC,created_at ASC LIMIT 10");
    return {title:"🌟 Ranking global · Nivel",rows:r.rows,description:x=>"<@"+x.user_id+"> — Nivel **"+Number(x.level)+"** · "+Number(x.xp).toLocaleString("es-ES")+" XP"};
  }
  if(category==="coins"){
    const r=await pool.query("SELECT user_id,balance,lifetime_earned FROM economy_global_wallets WHERE balance>0 ORDER BY balance DESC,lifetime_earned DESC LIMIT 10");
    return {title:"🪙 Ranking global · Monedero",rows:r.rows,description:x=>"<@"+x.user_id+"> — **"+Number(x.balance).toLocaleString("es-ES")+" 🪙** · Ganado históricamente: "+Number(x.lifetime_earned).toLocaleString("es-ES")};
  }
  if(category==="pets"){
    const r=await pool.query(
      `SELECT owner_id,pet_name,level,xp,rarity FROM (
         SELECT DISTINCT ON (p.owner_id) p.owner_id,COALESCE(NULLIF(p.nickname,''),s.name) AS pet_name,p.level,p.xp,s.rarity
         FROM economy_pets p JOIN economy_pet_species s USING(species_key)
         ORDER BY p.owner_id,p.level DESC,p.xp DESC,p.acquired_at ASC
       ) best ORDER BY level DESC,xp DESC LIMIT 10`
    );
    return {title:"🐾 Ranking global · Mascotas",rows:r.rows,description:x=>"<@"+x.owner_id+"> — **"+x.pet_name+"** · Nivel "+Number(x.level)+" · "+Number(x.xp).toLocaleString("es-ES")+" XP · "+x.rarity};
  }
  if(category==="clubs"){
    const r=await pool.query(
      "SELECT c.name,c.level,c.xp,c.bank_balance,(SELECT COUNT(*) FROM economy_club_members m WHERE m.club_id=c.club_id)::int AS members FROM economy_clubs c ORDER BY c.level DESC,c.xp DESC,c.bank_balance DESC LIMIT 10"
    );
    return {title:"🛡️ Ranking global · Clubs",rows:r.rows,description:x=>"**"+x.name+"** — Nivel "+Number(x.level)+" · "+Number(x.xp).toLocaleString("es-ES")+" XP · "+Number(x.members)+" miembros · Banco "+Number(x.bank_balance).toLocaleString("es-ES")+" 🪙"};
  }
  const r=await pool.query(
    "SELECT user_id,COUNT(*)::int AS victories,COALESCE(SUM(reward_xp),0)::bigint AS xp FROM economy_boss_fights WHERE victory=TRUE GROUP BY user_id ORDER BY victories DESC,xp DESC LIMIT 10"
  );
  return {title:"⚔️ Ranking global · Jefes derrotados",rows:r.rows,description:x=>"<@"+x.user_id+"> — **"+Number(x.victories)+" victorias** · "+Number(x.xp).toLocaleString("es-ES")+" XP obtenida"};
}

export async function handleEconomyRpgRankingInteraction(interaction){
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="rpgrank")return;
  try{
    await interaction.deferReply({ephemeral:true});
    const category=interaction.options.getString("categoria",true);
    const ranking=await getRanking(category);
    if(!ranking.rows.length){
      await editReplyEmbed(interaction, {content:"Todavía no hay datos suficientes para esta clasificación global."});
      return;
    }
    const lines=ranking.rows.map((row,index)=>medal(index)+" "+ranking.description(row));
    await editReplyEmbed(interaction, {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle(ranking.title).setDescription(lines.join("\n\n").slice(0,3900)).setFooter({text:"Clasificaciones globales: el progreso se comparte entre todos los servidores."})]});
  }catch(error){
    console.error("[RANKINGS RPG] Error:",error);
    const payload={content:"No se pudo consultar la clasificación global."};
    if(interaction.deferred||interaction.replied)await editReplyEmbed(interaction, payload).catch(()=>{});
    else await replyEmbed(interaction, {...payload,ephemeral:true}).catch(()=>{});
  }
}

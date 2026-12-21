import { EmbedBuilder, SlashCommandBuilder, PermissionFlagsBits, ChannelType } from "discord.js";
import { pool } from "../database/database.js";

const COLOR=0x5865f2;
const embed=(title,description,color=COLOR)=>new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({text:"NEXUS BOT · Salas de voz temporales"}).setTimestamp();

export const temporaryVoiceCommandDefinitions=[
 new SlashCommandBuilder().setName("voztemp").setDescription("Gestiona tu sala de voz temporal.")
  .addSubcommand(s=>s.setName("nombre").setDescription("Cambia el nombre de tu sala.").addStringOption(o=>o.setName("nombre").setDescription("Nuevo nombre.").setMaxLength(80).setRequired(true)))
  .addSubcommand(s=>s.setName("limite").setDescription("Cambia el límite de usuarios.").addIntegerOption(o=>o.setName("usuarios").setDescription("0 = sin límite; máximo 99.").setMinValue(0).setMaxValue(99).setRequired(true)))
  .addSubcommand(s=>s.setName("bloquear").setDescription("Impide que otros miembros entren en tu sala."))
  .addSubcommand(s=>s.setName("desbloquear").setDescription("Permite que otros miembros entren en tu sala."))
  .addSubcommand(s=>s.setName("expulsar").setDescription("Desconecta a un miembro de tu sala.").addUserOption(o=>o.setName("miembro").setDescription("Miembro que se desconectará.").setRequired(true)))
  .addSubcommand(s=>s.setName("transferir").setDescription("Transfiere la propiedad de la sala (PREMIUM).").addUserOption(o=>o.setName("miembro").setDescription("Nuevo propietario conectado a la sala.").setRequired(true)))
  .toJSON()
];

async function getConfig(guildId){
 const r=await pool.query("SELECT * FROM temporary_voice_settings WHERE guild_id=$1",[guildId]);
 return r.rows[0]||null;
}
async function getRoom(guildId,channelId){
 const r=await pool.query("SELECT * FROM temporary_voice_rooms WHERE guild_id=$1 AND channel_id=$2",[guildId,channelId]);
 return r.rows[0]||null;
}
function canManage(interaction,room,config){
 if(interaction.guild?.ownerId===interaction.user.id)return true;
 if(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)||interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)||interaction.memberPermissions?.has(PermissionFlagsBits.MoveMembers))return true;
 if(room.owner_id===interaction.user.id)return true;
 return (Array.isArray(config?.staff_role_ids)?config.staff_role_ids:[]).some(id=>interaction.member?.roles?.cache?.has(id));
}
async function reply(interaction,title,description,color=COLOR){
 const payload={embeds:[embed(title,description,color)],ephemeral:true,allowedMentions:{parse:[]}};
 if(interaction.deferred||interaction.replied)return interaction.followUp(payload);
 return interaction.reply(payload);
}

export async function handleTemporaryVoiceInteraction(interaction){
 if(!interaction.isChatInputCommand()||interaction.commandName!=="voztemp")return false;
 if(!interaction.inGuild())return reply(interaction,"Salas temporales","Este comando solo está disponible en un servidor.",0xed4245);
 const config=await getConfig(interaction.guildId);
 if(!config?.enabled)return reply(interaction,"Módulo desactivado","Un administrador debe activar Salas de voz temporales desde NEXUS CONTROL.",0xed4245);
 const voiceChannel=interaction.member?.voice?.channel;
 if(!voiceChannel)return reply(interaction,"Entra en tu sala","Debes estar conectado a una sala de voz temporal.");
 const room=await getRoom(interaction.guildId,voiceChannel.id);
 if(!room)return reply(interaction,"Sala no gestionada","Este canal no es una sala temporal de NEXUS BOT.",0xed4245);
 if(!canManage(interaction,room,config))return reply(interaction,"Sin permisos","Solo el propietario de la sala, el equipo autorizado o un administrador puede gestionarla.",0xed4245);
 const sub=interaction.options.getSubcommand();
 try{
  if(sub==="nombre"){
   const name=interaction.options.getString("nombre",true).trim();
   if(!name)return reply(interaction,"Nombre no válido","Indica un nombre para la sala.",0xed4245);
   await voiceChannel.setName(name.slice(0,80),"Cambio solicitado mediante /voztemp nombre");
   return reply(interaction,"Nombre actualizado",`La sala ahora se llama **${name.slice(0,80)}**.`);
  }
  if(sub==="limite"){
   const limit=interaction.options.getInteger("usuarios",true);
   await voiceChannel.setUserLimit(limit);
   return reply(interaction,"Límite actualizado",limit===0?"La sala no tiene límite de usuarios.":`Ahora pueden entrar hasta **${limit}** usuarios.`);
  }
  if(sub==="bloquear"||sub==="desbloquear"){
   const everyone=interaction.guild.roles.everyone;
   await voiceChannel.permissionOverwrites.edit(everyone,{Connect:sub==="desbloquear"?true:false});
   return reply(interaction,sub==="bloquear"?"Sala bloqueada":"Sala desbloqueada",sub==="bloquear"?"Los nuevos miembros ya no pueden conectarse.":"Los miembros pueden volver a conectarse.");
  }
  if(sub==="expulsar"){
   const target=interaction.options.getMember("miembro");
   if(!target)return reply(interaction,"Miembro no encontrado","No se pudo encontrar al miembro indicado.",0xed4245);
   if(target.voice.channelId!==voiceChannel.id)return reply(interaction,"Miembro fuera de la sala","Ese miembro no está conectado a tu sala.",0xed4245);
   await target.voice.disconnect("Expulsado de una sala de voz temporal");
   return reply(interaction,"Miembro desconectado",`Se ha desconectado a **${target.user.tag}**.`);
  }
  if(sub==="transferir"){
   const premium=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[interaction.guildId]);
   if(premium.rows[0]?.premium_status!=="premium_permanent")return reply(interaction,"Función PREMIUM","La transferencia de propiedad requiere NEXUS BOT PREMIUM permanente.",0xed4245);
   const target=interaction.options.getMember("miembro");
   if(!target||target.user.bot||target.voice.channelId!==voiceChannel.id)return reply(interaction,"Nuevo propietario no válido","El nuevo propietario debe ser un miembro humano conectado a esta sala.",0xed4245);
   await voiceChannel.permissionOverwrites.edit(room.owner_id,{ManageChannels:false,MoveMembers:false,MuteMembers:false,DeafenMembers:false});
   await voiceChannel.permissionOverwrites.edit(target.id,{ViewChannel:true,Connect:true,Speak:true,ManageChannels:true,MoveMembers:true,MuteMembers:true,DeafenMembers:true});
   await pool.query("UPDATE temporary_voice_rooms SET owner_id=$3 WHERE guild_id=$1 AND channel_id=$2",[interaction.guildId,voiceChannel.id,target.id]);
   return reply(interaction,"Propiedad transferida",`<@!${target.id}> es ahora propietario de la sala.`);
  }
 }catch(error){
  console.error("[SALAS TEMPORALES] Error al gestionar una sala:",error);
  return reply(interaction,"No se pudo aplicar el cambio","Comprueba que NEXUS BOT tenga Gestionar canales y Mover miembros, y que su rol esté por encima de los permisos necesarios.",0xed4245);
 }
 return false;
}

export async function handleTemporaryVoiceStateUpdate(oldState,newState){
 const guild=newState.guild||oldState.guild;
 if(!guild)return;
 try{
  if(newState.channelId&&newState.channelId!==oldState.channelId){
   const config=await getConfig(guild.id);
   if(config?.enabled&&newState.channelId===config.lobby_channel_id){
    const botMember=guild.members.me??await guild.members.fetchMe().catch(()=>null);
    if(!botMember?.permissions.has(PermissionFlagsBits.ManageChannels)||!botMember.permissions.has(PermissionFlagsBits.MoveMembers)){
     console.warn("[SALAS TEMPORALES] Faltan Gestionar canales o Mover miembros en "+guild.id);
    }else{
     const member=newState.member??await guild.members.fetch(newState.id).catch(()=>null);
     if(member&&!member.user.bot){
      const baseName=(member.displayName||member.user.username)+" · Sala";
      const overwrites=[
       {id:guild.roles.everyone.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak]},
       {id:member.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.MoveMembers,PermissionFlagsBits.MuteMembers,PermissionFlagsBits.DeafenMembers]}
      ];
      for(const roleId of (Array.isArray(config.staff_role_ids)?config.staff_role_ids:[])){
       if(/^\d{17,20}$/.test(roleId))overwrites.push({id:roleId,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.MoveMembers,PermissionFlagsBits.MuteMembers,PermissionFlagsBits.DeafenMembers]});
      }
      const channel=await guild.channels.create({name:baseName.slice(0,80),type:ChannelType.GuildVoice,parent:config.category_id||undefined,permissionOverwrites:overwrites,reason:"Creación automática de sala temporal"});
      await pool.query("INSERT INTO temporary_voice_rooms(guild_id,channel_id,owner_id) VALUES($1,$2,$3)",[guild.id,channel.id,member.id]);
      try{await member.voice.setChannel(channel,"Entrada en el canal de creación de salas temporales");}
      catch(error){await pool.query("DELETE FROM temporary_voice_rooms WHERE guild_id=$1 AND channel_id=$2",[guild.id,channel.id]);await channel.delete("No se pudo mover al propietario a su sala temporal").catch(()=>null);throw error;}
    }
   }
  }
 }
  const oldChannel=oldState.channel;
  if(oldChannel&&oldChannel.type===ChannelType.GuildVoice&&oldChannel.members.size===0){
   const room=await getRoom(guild.id,oldChannel.id);
   if(room){
    await pool.query("DELETE FROM temporary_voice_rooms WHERE guild_id=$1 AND channel_id=$2",[guild.id,oldChannel.id]);
    await oldChannel.delete("Sala temporal vacía").catch(error=>console.warn("[SALAS TEMPORALES] No se pudo eliminar una sala vacía:",error?.message||error));
   }
  }
 }catch(error){console.error("[SALAS TEMPORALES] Error procesando cambio de voz:",error);}
}

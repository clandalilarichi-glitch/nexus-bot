import { Client, GatewayIntentBits, Partials } from "discord.js";
import { env } from "./config/env.js";
import { initializeLavalink, handleDiscordVoiceStateUpdate, handleDiscordVoiceServerUpdate, closeLavalink, setLavalinkReadyHandler } from "./services/audio/lavalink.js";
import { musicCommandDefinitions, handleMusicInteraction } from "./services/music.js";
import { radioFmCommandDefinitions, handleRadioFmInteraction, restoreAlwaysOnRadios, handleRadioBotVoiceStateUpdate } from "./services/radio-fm.js";
import { syncAudioConfigurations } from "./services/audio-config-sync.js";
import {
  closeDatabase,
  connectDatabase
} from "./database/database.js";
import { initializeDatabase } from "./database/schema.js";
import { migrateLegacyPublicBotData, migrateLegacyModerationConfig } from "./database/legacy-migrations.js";
import { initializeBackupsDatabase } from "./database/backups.js";
import { initializeBirthdaysDatabase } from "./database/birthdays.js";
import { initializeCustomCommandsDatabase } from "./database/custom-commands.js";
import { initializeDiagnosticsDatabase } from "./database/diagnostics.js";
import { initializeExternalNotificationsDatabase } from "./database/external-notifications.js";
import { initializeStarboardDatabase } from "./database/starboard.js";
import { initializeTranslationDatabase } from "./database/translation.js";
import { initializeAudioDatabase } from "./database/audio.js";
import { initializeAlliancesDatabase } from "./database/alliances.js";
import { initializeAffiliationsDatabase } from "./database/affiliations.js";
import { initializeTournamentsDatabase } from "./database/tournaments.js";
import { initializeBoostersDatabase } from "./database/boosters.js";
import { initializeGiveawaysDatabase } from "./database/giveaways.js";
import { initializeCalendarDatabase } from "./database/calendar.js";
import { initializeRemindersDatabase } from "./database/reminders.js";
import { initializeScheduledPostsDatabase } from "./database/scheduled-posts.js";
import { initializeTemporaryRolesDatabase } from "./database/temporary-roles.js";
import { initializeTemporaryVoiceDatabase } from "./database/temporary-voice.js";
import { initializeEconomyDatabase } from "./database/economy.js";
import { initializeEconomyRpgDatabase } from "./database/economy-rpg.js";
import { economyCommandDefinitions, handleEconomyInteraction, recordWeeklyMissionProgress } from "./services/economy.js";
import { economyExtraCommandDefinitions, handleEconomyExtraInteraction } from "./services/economy-extras.js";
import { economyCasinoCommandDefinitions, handleEconomyCasinoInteraction } from "./services/economy-casino.js";
import { economyRpgActivityCommandDefinitions, handleEconomyRpgActivityInteraction } from "./services/economy-rpg-activities.js";
import { economyRpgProfessionCommandDefinitions, handleEconomyRpgProfessionInteraction } from "./services/economy-rpg-professions.js";
import { economyRpgMarketCommandDefinitions, handleEconomyRpgMarketInteraction, processExpiredMarketAuctions } from "./services/economy-rpg-market.js";
import { economyPetCommandDefinitions, handleEconomyPetInteraction } from "./services/economy-pets.js";
import { economyRpgCommunityCommandDefinitions, handleEconomyRpgCommunityInteraction } from "./services/economy-rpg-community.js";
import { economyRpgItemsCommandDefinitions, handleEconomyRpgItemsInteraction } from "./services/economy-rpg-items.js";
import { economyRpgBossCommandDefinitions, handleEconomyRpgBossInteraction } from "./services/economy-rpg-bosses.js";
import { economyRpgRaceCommandDefinitions, handleEconomyRpgRaceInteraction } from "./services/economy-rpg-races.js";
import { economyLotteryCommandDefinitions, handleEconomyLotteryInteraction, processEconomyLottery } from "./services/economy-lottery.js";
import { economyRpgPetGameCommandDefinitions, handleEconomyRpgPetGameInteraction } from "./services/economy-rpg-pet-games.js";
import { economyRpgRankingCommandDefinitions, handleEconomyRpgRankingInteraction } from "./services/economy-rpg-rankings.js";
import { economyRpgStallCommandDefinitions, handleEconomyRpgStallInteraction } from "./services/economy-rpg-stalls.js";
import { achievementsCommandDefinitions, handleAchievementsInteraction } from "./services/achievements.js";
import { profilesCommandDefinitions, handleProfilesInteraction } from "./services/profiles.js";
import { processVoiceActivityRewards, rewardChatActivity, seedVoiceActivity } from "./services/economy-activity.js";
import { processRoleSalaryPayments } from "./services/economy-salaries.js";
import {
  markGuildAsLeft,
  registerGuild,
  updateGuildMemberCount
} from "./database/guilds.js";
import { publishGlobalStats } from "./services/control-stats.js";
import { syncPremiumEntitlements } from "./services/control-premium.js";
import { handleStarboardReaction } from "./services/starboard.js";
import { syncStarboardConfigurations } from "./services/starboard-config-sync.js";
import { handleCommunityRoleInteraction, handleCommunityRoleReactionAdd, handleCommunityRoleReactionRemove } from "./services/community-role-interactions.js";
import { staffStatisticsCommandDefinitions, handleStaffStatisticsInteraction } from "./services/staff-statistics.js";
import { syncStaffStatisticsConfigurations } from "./services/staff-statistics-config-sync.js";
import { handleHelpInteraction, helpCommandDefinitions } from "./services/help.js";
import { moderationCommandDefinitions, handleModerationInteraction, registerModerationCommands, registerModerationGuildCommands, logModerationMemberEvent, logModerationMessageUpdate, logModerationMessageDelete, logModerationRoleChange, logModerationRolePermissionChange, logDiscordAuditEntry, processExpiredTemporaryBans } from "./services/moderation.js";
import { syncModerationConfigurations } from "./services/moderation-config-sync.js";
import { handleSanctionAppealsInteraction } from "./services/sanction-appeals.js";
import { handleAntiSpamMessage } from "./services/antispam.js";
import { handleAntiRaidMemberAdd, initializeAntiRaidLocks } from "./services/antiraid.js";
import { levelsCommandDefinitions, handleLevelsInteraction, awardMessageXp } from "./services/levels.js";
import { syncCommunityConfigurations } from "./services/community-config-sync.js";
import { syncLevelsConfigurations } from "./services/levels-config-sync.js";
import { syncProfilesConfigurations } from "./services/profiles-config-sync.js";
import { processLevelsAdminActions } from "./services/levels-admin-sync.js";
import { processLevelsDataRequests } from "./services/levels-data-sync.js";
import { syncTicketsConfigurations } from "./services/tickets-config-sync.js";
import { syncPartnersConfigurations } from "./services/partners-config-sync.js";
import { syncAlliancesConfigurations } from "./services/alliances-config-sync.js";
import { syncAffiliationsConfigurations } from "./services/affiliations-config-sync.js";
import { syncTournamentsConfigurations } from "./services/tournaments-config-sync.js";
import { tournamentsCommandDefinitions, handleTournamentsInteraction } from "./services/tournaments.js";
import { alliancesCommandDefinitions, handleAlliancesInteraction, handleAllianceMessage } from "./services/alliances.js";
import { affiliationsCommandDefinitions, handleAffiliationsInteraction, handleAffiliationMessage, runAffiliationsAutomations } from "./services/affiliations.js";
import { handlePartnerMessage, handlePartnersInteraction, processPartnerRenewals } from "./services/partners.js";
import { syncInvitesConfigurations } from "./services/invites-config-sync.js";
import { syncEconomyConfigurations } from "./services/economy-config-sync.js";
import { syncVerificationConfigurations } from "./services/verification-config-sync.js";
import { handleVerificationInteraction, handleVerificationMemberAdd } from "./services/verification.js";
import { handleInviteMemberAdd, handleInviteMemberRemove, handleInvitesInteraction, initializeInviteTracking, refreshVanityProgress, refreshInviteRewardRoles, refreshInviteMilestoneRewards, invitesCommandDefinitions } from "./services/invites.js";
import { handleTicketsInteraction, processInactiveTickets, processRatedTicketCleanup, recordTicketActivity, ticketsCommandDefinitions } from "./services/tickets.js";
import { syncCommunityChannels } from "./services/community-channel-sync.js";
import { bumpCommandDefinitions, handleBumpInteraction, handleBumpMessage, processBumpReminders, refreshBumpMilestoneRewards } from "./services/bump.js";
import { syncBumpConfigurations } from "./services/bump-config-sync.js";
import { syncBoostersConfigurations } from "./services/boosters-config-sync.js";
import { boostersCommandDefinitions, handleBoosterMemberUpdate, handleBoosterMemberRemove, handleBoostersInteraction } from "./services/boosters.js";
import { giveawaysCommandDefinitions, handleGiveawaysInteraction, processDueGiveaways } from "./services/giveaways.js";
import { syncGiveawaysConfigurations } from "./services/giveaways-config-sync.js";
import { calendarCommandDefinitions, handleCalendarInteraction, processCalendarEvents } from "./services/calendar.js";
import { remindersCommandDefinitions, handleRemindersInteraction, processDueReminders } from "./services/reminders.js";
import { syncRemindersConfigurations } from "./services/reminders-config-sync.js";
import { scheduledPostsCommandDefinitions, handleScheduledPostsInteraction, processDueScheduledPosts } from "./services/scheduled-posts.js";
import { syncScheduledPostsConfigurations } from "./services/scheduled-posts-config-sync.js";
import { syncCalendarConfigurations } from "./services/calendar-config-sync.js";
import { temporaryRolesCommandDefinitions, handleTemporaryRolesInteraction, processExpiredTemporaryRoles } from "./services/temporary-roles.js";
import { temporaryVoiceCommandDefinitions, handleTemporaryVoiceInteraction, handleTemporaryVoiceStateUpdate } from "./services/temporary-voice.js";
import { syncTemporaryVoiceConfigurations } from "./services/temporary-voice-config-sync.js";
import { syncTemporaryRolesConfigurations } from "./services/temporary-roles-config-sync.js";
import { antiScamCommandDefinitions, handleAntiScamInteraction, handleAntiScamMessage } from "./services/anti-scam.js";
import { syncAntiScamConfigurations } from "./services/anti-scam-config-sync.js";
import { initializeReportsDatabase } from "./database/reports.js";
import { reportsCommandDefinitions, handleReportsInteraction } from "./services/reports.js";
import { syncReportsConfigurations } from "./services/reports-config-sync.js";
import { initializeApplicationsDatabase } from "./database/applications.js";
import { applicationsCommandDefinitions, handleApplicationsInteraction, processApplicationInterviewReminders } from "./services/applications.js";
import { syncApplicationsConfigurations } from "./services/applications-config-sync.js";
import { initializeSuggestionsDatabase } from "./database/suggestions.js";
import { suggestionsCommandDefinitions, handleSuggestionsInteraction } from "./services/suggestions.js";
import { syncSuggestionsConfigurations } from "./services/suggestions-config-sync.js";
import { initializePollsDatabase } from "./database/polls.js";
import { pollsCommandDefinitions, handlePollsInteraction, processPollExpirations } from "./services/polls.js";
import { syncPollsConfigurations } from "./services/polls-config-sync.js";
import { initializeConfessionsDatabase } from "./database/confessions.js";
import { confessionsCommandDefinitions, handleConfessionsInteraction } from "./services/confessions.js";
import { syncConfessionsConfigurations } from "./services/confessions-config-sync.js";
import { initializeMinigamesDatabase } from "./database/minigames.js";
import { initializeAfkDatabase } from "./database/afk.js";
import { minigamesCommandDefinitions, handleMinigamesInteraction, processMinigameExpirations } from "./services/minigames.js";
import { syncMinigamesConfigurations } from "./services/minigames-config-sync.js";
import { processVoteEvents } from "./services/votes-sync.js";
import { afkCommandDefinitions, handleAfkInteraction, handleAfkMessage } from "./services/afk.js";
import { syncAfkConfigurations } from "./services/afk-config-sync.js";
import { initializeAiDatabase } from "./database/ai.js";
import { aiCommandDefinitions, handleAiInteraction } from "./services/ai.js";
import { translationCommandDefinitions, handleTranslationInteraction } from "./services/translation.js";
import { syncTranslationConfigurations } from "./services/translation-config-sync.js";
import { syncAiConfigurations } from "./services/ai-config-sync.js";
import { initializeApiDatabase } from "./database/api.js";
import { syncApiConfigurations } from "./services/api-config-sync.js";
import { syncAutomationConfigurations } from "./services/automations-config-sync.js";
import { dispatchAutomationEvent } from "./services/automations.js";
import { dispatchApiEvent } from "./services/api.js";
import { backupsCommandDefinitions, handleBackupsInteraction, syncBackupsConfigurations, processScheduledBackups } from "./services/backups.js";
import { birthdaysCommandDefinitions, handleBirthdaysInteraction, syncBirthdaysConfigurations, processBirthdays, processExpiredBirthdayRoles } from "./services/birthdays.js";
import { customCommandsCommandDefinitions, handleCustomCommandsInteraction, syncCustomCommandsConfigurations } from "./services/custom-commands.js";
import { diagnosticsCommandDefinitions, handleDiagnosticsInteraction, syncDiagnosticsConfigurations } from "./services/diagnostics.js";
import { syncExternalNotificationsConfigurations, processExternalNotifications } from "./services/external-notifications.js";
import { syncVotesConfigurations } from "./services/votes-config-sync.js";
import {
  handleCommunityMemberAdd,
  handleCommunityMemberRemove,
  handleCommunityPresentation
} from "./services/community-events.js";

const helpModuleGroups = [
  { name: "Moderación y seguridad", commands: moderationCommandDefinitions },
  { name: "Comunidad", commands: [] },
  { name: "Verificación", commands: [] },
  { name: "Starboard", commands: [] },
  { name: "Socios", commands: [] },
  { name: "Anti-spam", commands: [] },
  { name: "Anti-raid", commands: [] },
  { name: "Automatizaciones", commands: [] },
  { name: "API", commands: [] },
  { name: "Notificaciones externas", commands: [] },
  { name: "Votos", commands: [] },
  { name: "Panel web", commands: [] },
  { name: "Niveles y experiencia", commands: levelsCommandDefinitions },
  { name: "Tickets", commands: ticketsCommandDefinitions },
  { name: "Invitaciones", commands: invitesCommandDefinitions },
  { name: "Economía", commands: [...economyCommandDefinitions, ...economyExtraCommandDefinitions, ...economyCasinoCommandDefinitions, ...economyRpgActivityCommandDefinitions, ...economyRpgProfessionCommandDefinitions, ...economyRpgMarketCommandDefinitions, ...economyPetCommandDefinitions, ...economyRpgCommunityCommandDefinitions, ...economyRpgItemsCommandDefinitions, ...economyRpgBossCommandDefinitions, ...economyRpgRaceCommandDefinitions, ...economyLotteryCommandDefinitions, ...economyRpgPetGameCommandDefinitions, ...economyRpgRankingCommandDefinitions, ...economyRpgStallCommandDefinitions] },
  { name: "Logros", commands: achievementsCommandDefinitions },
  { name: "Bump", commands: bumpCommandDefinitions },
  { name: "Alianzas", commands: alliancesCommandDefinitions },
  { name: "Afiliaciones", commands: affiliationsCommandDefinitions },
  { name: "Torneos", commands: tournamentsCommandDefinitions },
  { name: "Boosters", commands: boostersCommandDefinitions },
  { name: "Sorteos", commands: giveawaysCommandDefinitions },
  { name: "Calendario", commands: calendarCommandDefinitions },
  { name: "Roles temporales", commands: temporaryRolesCommandDefinitions },
  { name: "Anti-estafas", commands: antiScamCommandDefinitions },
  { name: "Reportes", commands: reportsCommandDefinitions },
  { name: "Postulaciones", commands: applicationsCommandDefinitions },
  { name: "Sugerencias", commands: suggestionsCommandDefinitions },
  { name: "Encuestas", commands: pollsCommandDefinitions },
  { name: "Confesiones", commands: confessionsCommandDefinitions },
  { name: "Minijuegos", commands: minigamesCommandDefinitions },
  { name: "AFK", commands: afkCommandDefinitions },
  { name: "Inteligencia artificial", commands: aiCommandDefinitions },
  { name: "Música", commands: musicCommandDefinitions },
  { name: "Radio FM", commands: radioFmCommandDefinitions },
  { name: "Copias de seguridad", commands: backupsCommandDefinitions },
  { name: "Cumpleaños", commands: birthdaysCommandDefinitions },
  { name: "Comandos personalizados", commands: customCommandsCommandDefinitions },
  { name: "Diagnóstico", commands: diagnosticsCommandDefinitions },
  { name: "Perfiles", commands: profilesCommandDefinitions },
  { name: "Recordatorios", commands: remindersCommandDefinitions },
  { name: "Publicaciones programadas", commands: scheduledPostsCommandDefinitions },
  { name: "Estadísticas del equipo", commands: staffStatisticsCommandDefinitions },
  { name: "Salas temporales", commands: temporaryVoiceCommandDefinitions },
  { name: "Traducción", commands: translationCommandDefinitions }
];

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildInvites, GatewayIntentBits.GuildVoiceStates],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User]
});

const STATS_SYNC_INTERVAL = 15 * 60 * 1000;
const PREMIUM_SYNC_INTERVAL = 5 * 60 * 1000;
let statsSyncTimer = null;
let starboardSyncTimer = null;
let audioConfigSyncTimer = null;
let premiumSyncTimer = null;
let communitySyncTimer = null;
let communityChannelsSyncTimer = null;
let levelsSyncTimer = null;
let profilesSyncTimer = null;
let levelsAdminTimer = null;
let levelsDataTimer = null;
let ticketsSyncTimer = null;
let ticketsSweepTimer = null;
let ticketsCleanupTimer = null;
let partnersSyncTimer = null;
let partnersRenewalTimer = null;
let alliancesSyncTimer = null;
let affiliationsSyncTimer = null;
let affiliationsAutomationTimer = null;
let tournamentsSyncTimer = null;
let invitesSyncTimer = null;
let economySyncTimer = null;
let verificationSyncTimer = null;
let bumpSyncTimer = null;
let bumpReminderTimer = null;
let boostersSyncTimer = null;
let giveawaysTimer = null;
let giveawaysConfigSyncTimer = null;
let calendarTimer = null;
let remindersTimer = null;
let remindersSyncTimer = null;
let scheduledPostsTimer = null;
let scheduledPostsSyncTimer = null;
let calendarSyncTimer = null;
let temporaryRolesTimer = null;
let temporaryRolesSyncTimer = null;
let temporaryVoiceSyncTimer = null;
let antiScamSyncTimer = null;
let reportsSyncTimer = null;
let applicationsTimer = null;
let applicationsSyncTimer = null;
let suggestionsSyncTimer = null;
let pollsTimer = null;
let pollsSyncTimer = null;
let confessionsSyncTimer = null;
let minigamesTimer = null;
let minigamesSyncTimer = null;
let votesSyncTimer = null;
let afkSyncTimer = null;
let aiSyncTimer = null;
let translationSyncTimer = null;
let apiSyncTimer = null;
let automationsSyncTimer = null;
let backupsSyncTimer = null;
let backupsTimer = null;
let birthdaysSyncTimer = null;
let birthdaysTimer = null;
let birthdayRolesTimer = null;
let customCommandsSyncTimer = null;
let diagnosticsSyncTimer = null;
let externalNotificationsSyncTimer = null;
let externalNotificationsTimer = null;
let staffStatisticsSyncTimer = null;
let moderationSyncTimer = null;
let temporaryBanTimer = null;
let voiceActivityTimer = null;
let roleSalaryTimer = null;
let marketAuctionTimer = null;
let lotteryTimer = null;
let vanityRefreshTimer = null;
let isShuttingDown = false;

async function syncGlobalStats() {
  try {
    console.log("[NEXUS CONTROL] Iniciando sincronización de estadísticas...");

    const result = await publishGlobalStats(client);

    if (result?.skipped) {
      if (result.reason === "integration_not_configured") {
        console.error(
          "[NEXUS CONTROL] Sincronización omitida: falta CONTROL_STATS_URL o BOT_STATS_SECRET."
        );
      } else {
        console.log(
          `[NEXUS CONTROL] Sincronización omitida: ${result.reason ?? "motivo no indicado"}.`
        );
      }
      return;
    }

    if (result?.success) {
      console.log(
        `[NEXUS CONTROL] Sincronización confirmada: ${result.guildCount} servidores | ${result.estimatedUserCount} usuarios estimados.`
      );
      return;
    }

    if (result?.success === false) {
      console.error(
        "[NEXUS CONTROL] La publicación de estadísticas ha fallado. Consulta el error anterior para ver el motivo."
      );
      return;
    }

    console.warn(
      "[NEXUS CONTROL] La función de estadísticas terminó sin confirmar el resultado."
    );
  } catch (error) {
    console.error(
      "[NEXUS CONTROL] Error inesperado durante la sincronización:",
      error
    );
  }
}

client.once("clientReady", async (readyClient) => {
  console.log(`[DISCORD] Conectado como ${readyClient.user.tag}`);
  setLavalinkReadyHandler(() => restoreAlwaysOnRadios(readyClient));
  initializeLavalink(readyClient);
  try {
    await registerModerationCommands([...helpCommandDefinitions, ...helpModuleGroups.flatMap(module => module.commands)], [...readyClient.guilds.cache.keys()]);
  } catch (error) {
    console.error("[MODERACIÓN] No se pudieron registrar los comandos:", error);
  }
  console.log(`[NEXUS BOT] Entorno: ${env.nodeEnv}`);
  console.log(
    `[NEXUS CONTROL] Configuración: URL ${env.controlStatsUrl ? "configurada" : "NO configurada"} | secreto ${env.botStatsSecret ? "configurado" : "NO configurado"}.`
  );

  for (const guild of readyClient.guilds.cache.values()) {
    try {
      await registerGuild(guild);
    } catch (error) {
      console.error(
        `[GUILD] No se pudo sincronizar ${guild.name} (${guild.id}):`,
        error
      );
    }
  }

  console.log(
    `[GUILD] Sincronización completada: ${readyClient.guilds.cache.size} servidores.`
  );

  await syncGlobalStats();
  await syncStaffStatisticsConfigurations();
  await syncStarboardConfigurations();
  await syncPremiumEntitlements();
  await syncAudioConfigurations().catch(error => console.error("[AUDIO] Error sincronizando configuración:", error));
  await syncCommunityConfigurations(readyClient);
  await syncLevelsConfigurations(readyClient);
  await syncProfilesConfigurations(readyClient);
  await processLevelsAdminActions(readyClient);
  await processLevelsDataRequests(readyClient);
  await syncTicketsConfigurations(readyClient);
  await syncPartnersConfigurations();
  await syncAlliancesConfigurations(readyClient);
  await syncAffiliationsConfigurations(readyClient);
  await syncTournamentsConfigurations(readyClient);
  await syncGiveawaysConfigurations(readyClient);
  await syncCalendarConfigurations(readyClient);
  await syncRemindersConfigurations(readyClient);
  await processDueReminders(readyClient).catch(error => console.error("[RECORDATORIOS] Error en revisión inicial:", error));
  await syncScheduledPostsConfigurations(readyClient);
  await processDueScheduledPosts(readyClient).catch(error => console.error("[PUBLICACIONES] Error en revisión inicial:", error));
  await syncTemporaryRolesConfigurations(readyClient);
  await syncTemporaryVoiceConfigurations(readyClient);
  await processExpiredTemporaryRoles(readyClient);
  await syncAntiScamConfigurations(readyClient);
  await syncReportsConfigurations(readyClient);
  await syncApplicationsConfigurations(readyClient);
  await syncSuggestionsConfigurations(readyClient);
  await syncPollsConfigurations(readyClient);
  await syncConfessionsConfigurations(readyClient);
  await syncMinigamesConfigurations(readyClient);
  await processMinigameExpirations(readyClient).catch(error => console.error("[MINIJUEGOS] Error en cierre inicial:", error));
  await processPollExpirations(readyClient).catch(error => console.error("[ENCUESTAS] Error en cierre inicial:", error));
  await processApplicationInterviewReminders(readyClient);
  await runAffiliationsAutomations(readyClient).catch(error => console.error('[AFILIACIONES] Error en automatizaciones:', error));
  await processPartnerRenewals(readyClient);
  await syncInvitesConfigurations(readyClient, false, true);
  await syncEconomyConfigurations(readyClient);
  await syncVerificationConfigurations(readyClient);
  await syncModerationConfigurations(readyClient);
  await processExpiredTemporaryBans(readyClient).catch(error => console.error("[MODERACIÓN] Error revisando baneos temporales:", error));
  await initializeAntiRaidLocks(readyClient);
  await syncBumpConfigurations();
  await processBumpReminders(readyClient);
  await syncBoostersConfigurations();
  await syncVotesConfigurations();
  await syncAfkConfigurations(readyClient);
  await syncAiConfigurations(readyClient);
  await syncTranslationConfigurations(readyClient);
  await syncApiConfigurations(readyClient);
  await syncAutomationConfigurations(readyClient);
  await syncBackupsConfigurations(readyClient);
  await processScheduledBackups(readyClient).catch(error => console.error("[COPIAS] Error en ejecución inicial:", error));
  await syncBirthdaysConfigurations(readyClient);
  await processBirthdays(readyClient).catch(error => console.error("[CUMPLEAÑOS] Error en ejecución inicial:", error));
  await processExpiredBirthdayRoles(readyClient).catch(error => console.error("[CUMPLEAÑOS] Error limpiando roles:", error));
  await syncCustomCommandsConfigurations(readyClient);
  await syncDiagnosticsConfigurations(readyClient);
  await syncExternalNotificationsConfigurations(readyClient);
  await processExternalNotifications(readyClient).catch(error => console.error("[NOTIFICACIONES EXTERNAS] Error inicial:",error));
  await processVoteEvents(readyClient);
  await initializeInviteTracking(readyClient);
  await refreshVanityProgress(readyClient);
  await processInactiveTickets(readyClient);
  await processRatedTicketCleanup(readyClient);
  await syncCommunityChannels(readyClient);

  if (starboardSyncTimer) clearInterval(starboardSyncTimer);
  starboardSyncTimer = setInterval(() => { void syncStarboardConfigurations(); }, 60000);
  starboardSyncTimer.unref?.();
  if (communitySyncTimer) clearInterval(communitySyncTimer);
  if (communityChannelsSyncTimer) clearInterval(communityChannelsSyncTimer);
  // Revisa cambios de Comunidad sin saturar Discord ni NEXUS CONTROL.
  // Los cambios del panel se aplican en un máximo aproximado de un minuto.
  communitySyncTimer = setInterval(() => {
    void syncCommunityConfigurations(client);
  }, 60 * 1000);
  communitySyncTimer.unref?.();

  if (communityChannelsSyncTimer) clearInterval(communityChannelsSyncTimer);
  // La estructura de canales y roles cambia con menos frecuencia que los ajustes del módulo.
  // Evita volver a consultar Discord y CONTROL cada minuto en todos los servidores.
  communityChannelsSyncTimer = setInterval(() => {
    void syncCommunityChannels(client);
  }, 5 * 60 * 1000);
  communityChannelsSyncTimer.unref?.();

  if (ticketsSyncTimer) clearInterval(ticketsSyncTimer);
  if (partnersSyncTimer) clearInterval(partnersSyncTimer);
  partnersSyncTimer = setInterval(() => { void syncPartnersConfigurations(); }, 60000);
  if (alliancesSyncTimer) clearInterval(alliancesSyncTimer);
  if (affiliationsSyncTimer) clearInterval(affiliationsSyncTimer);
  if (tournamentsSyncTimer) clearInterval(tournamentsSyncTimer);
  alliancesSyncTimer = setInterval(() => { void syncAlliancesConfigurations(client); }, 60000);
  affiliationsSyncTimer = setInterval(() => { void syncAffiliationsConfigurations(client); }, 60000);
  tournamentsSyncTimer = setInterval(() => { void syncTournamentsConfigurations(client); }, 60000);
  tournamentsSyncTimer.unref?.();
  affiliationsSyncTimer.unref?.();
  if (affiliationsAutomationTimer) clearInterval(affiliationsAutomationTimer);
  affiliationsAutomationTimer = setInterval(() => { void runAffiliationsAutomations(client).catch(error => console.error('[AFILIACIONES] Error en automatizaciones:', error)); }, 60 * 60 * 1000);
  affiliationsAutomationTimer.unref?.();
  alliancesSyncTimer.unref?.();
  partnersSyncTimer.unref?.();
  if (partnersRenewalTimer) clearInterval(partnersRenewalTimer);
  partnersRenewalTimer = setInterval(() => { void processPartnerRenewals(client).catch(error => console.error("[SOCIOS] Error revisando renovaciones:", error)); }, 60000);
  partnersRenewalTimer.unref?.();
  ticketsSyncTimer = setInterval(() => { void syncTicketsConfigurations(client); }, 60 * 1000);
  ticketsSyncTimer.unref?.();

  if (ticketsSweepTimer) clearInterval(ticketsSweepTimer);
  if (ticketsCleanupTimer) clearInterval(ticketsCleanupTimer);
  if (invitesSyncTimer) clearInterval(invitesSyncTimer);
  if (economySyncTimer) clearInterval(economySyncTimer);
  ticketsSweepTimer = setInterval(() => { void processInactiveTickets(client).catch(error => console.error("[TICKETS] Error revisando inactividad:", error)); }, 60 * 1000);
  ticketsSweepTimer.unref?.();
  ticketsCleanupTimer = setInterval(() => { void processRatedTicketCleanup(client).catch(error => console.error("[TICKETS] Error limpiando canales valorados:", error)); }, 5 * 60 * 1000);
  ticketsCleanupTimer.unref?.();

  if (invitesSyncTimer) clearInterval(invitesSyncTimer);
  if (voiceActivityTimer) clearInterval(voiceActivityTimer);
  if (roleSalaryTimer) clearInterval(roleSalaryTimer);
  if (vanityRefreshTimer) clearInterval(vanityRefreshTimer);
  vanityRefreshTimer = setInterval(() => { void refreshVanityProgress(client); void refreshInviteRewardRoles(client); void refreshInviteMilestoneRewards(client); void refreshBumpMilestoneRewards(client); }, 5 * 60 * 1000);
  vanityRefreshTimer.unref?.();
  invitesSyncTimer = setInterval(() => { void syncInvitesConfigurations(client, true); }, 60 * 1000);
  if (economySyncTimer) clearInterval(economySyncTimer);
  economySyncTimer = setInterval(() => { void syncEconomyConfigurations(client); }, 60 * 1000);
  if (verificationSyncTimer) clearInterval(verificationSyncTimer);
  verificationSyncTimer = setInterval(() => { void syncVerificationConfigurations(client); }, 60 * 1000);
  verificationSyncTimer.unref?.();
  if (moderationSyncTimer) clearInterval(moderationSyncTimer);
  if (temporaryBanTimer) clearInterval(temporaryBanTimer);
  if (bumpReminderTimer) clearInterval(bumpReminderTimer);
  if (temporaryVoiceSyncTimer) clearInterval(temporaryVoiceSyncTimer);
  moderationSyncTimer = setInterval(() => { void syncModerationConfigurations(client); }, 60 * 1000);
  moderationSyncTimer.unref?.();
  if (temporaryBanTimer) clearInterval(temporaryBanTimer);
  temporaryBanTimer = setInterval(() => {
    void processExpiredTemporaryBans(client).catch(error => console.error("[MODERACIÓN] Error revisando baneos temporales:", error));
  }, 60 * 1000);
  temporaryBanTimer.unref?.();
  if (bumpSyncTimer) clearInterval(bumpSyncTimer);
  bumpSyncTimer = setInterval(() => { void syncBumpConfigurations(); }, 60 * 1000);
  bumpSyncTimer.unref?.();
  if (bumpReminderTimer) clearInterval(bumpReminderTimer);
  bumpReminderTimer = setInterval(() => { void processBumpReminders(client); }, 60 * 1000);
  bumpReminderTimer.unref?.();
  boostersSyncTimer = setInterval(() => { void syncBoostersConfigurations(); }, 60 * 1000);
  boostersSyncTimer.unref?.();
  if (votesSyncTimer) clearInterval(votesSyncTimer);
  if (afkSyncTimer) clearInterval(afkSyncTimer);
  if (aiSyncTimer) clearInterval(aiSyncTimer);
  if (translationSyncTimer) clearInterval(translationSyncTimer);
  if (apiSyncTimer) clearInterval(apiSyncTimer);
  if (backupsSyncTimer) clearInterval(backupsSyncTimer);
  if (backupsTimer) clearInterval(backupsTimer);
  if (birthdaysSyncTimer) clearInterval(birthdaysSyncTimer);
  if (birthdaysTimer) clearInterval(birthdaysTimer);
  if (birthdayRolesTimer) clearInterval(birthdayRolesTimer);
  if (customCommandsSyncTimer) clearInterval(customCommandsSyncTimer);
  if (diagnosticsSyncTimer) clearInterval(diagnosticsSyncTimer);
  if (externalNotificationsSyncTimer) clearInterval(externalNotificationsSyncTimer);
  if (externalNotificationsTimer) clearInterval(externalNotificationsTimer);
  if (giveawaysTimer) clearInterval(giveawaysTimer);
  giveawaysTimer = setInterval(() => { void processDueGiveaways(client); }, 30000);
  if (giveawaysConfigSyncTimer) clearInterval(giveawaysConfigSyncTimer);
  giveawaysConfigSyncTimer = setInterval(() => { void syncGiveawaysConfigurations(client); }, 60000);
  giveawaysConfigSyncTimer.unref?.();
  giveawaysTimer.unref?.();
  void processDueGiveaways(client);
  if (calendarTimer) clearInterval(calendarTimer);
  if (calendarSyncTimer) clearInterval(calendarSyncTimer);
  if (temporaryRolesTimer) clearInterval(temporaryRolesTimer);
  if (temporaryRolesSyncTimer) clearInterval(temporaryRolesSyncTimer);
  calendarTimer = setInterval(() => { void processCalendarEvents(client).catch(error => console.error("[CALENDARIO] Error en el programador:", error)); }, 30000);
  if (scheduledPostsTimer) clearInterval(scheduledPostsTimer);
  scheduledPostsTimer = setInterval(() => { void processDueScheduledPosts(client).catch(error => console.error("[PUBLICACIONES] Error en el programador:", error)); }, 30000);
  scheduledPostsTimer.unref?.();
  if (scheduledPostsSyncTimer) clearInterval(scheduledPostsSyncTimer);
  scheduledPostsSyncTimer = setInterval(() => { void syncScheduledPostsConfigurations(client); }, 60000);
  scheduledPostsSyncTimer.unref?.();
  if (temporaryRolesTimer) clearInterval(temporaryRolesTimer);
  if (temporaryRolesSyncTimer) clearInterval(temporaryRolesSyncTimer);
  temporaryRolesTimer = setInterval(() => { void processExpiredTemporaryRoles(client).catch(error => console.error("[ROLES TEMPORALES] Error en expiraciones:", error)); }, 60 * 1000);
  temporaryRolesSyncTimer = setInterval(() => { void syncTemporaryRolesConfigurations(client); }, 60 * 1000);
  if (temporaryVoiceSyncTimer) clearInterval(temporaryVoiceSyncTimer);
  temporaryVoiceSyncTimer = setInterval(() => { void syncTemporaryVoiceConfigurations(client); }, 60 * 1000);
  temporaryVoiceSyncTimer.unref?.();
  temporaryRolesTimer.unref?.();
  temporaryRolesSyncTimer.unref?.();
  if (antiScamSyncTimer) clearInterval(antiScamSyncTimer);
  antiScamSyncTimer = setInterval(() => { void syncAntiScamConfigurations(client); }, 60 * 1000);
  antiScamSyncTimer.unref?.();
  if (reportsSyncTimer) clearInterval(reportsSyncTimer);
  reportsSyncTimer = setInterval(() => { void syncReportsConfigurations(client); }, 60 * 1000);
  reportsSyncTimer.unref?.();
  if (applicationsSyncTimer) clearInterval(applicationsSyncTimer);
  applicationsSyncTimer = setInterval(() => { void syncApplicationsConfigurations(client); }, 60 * 1000);
  applicationsSyncTimer.unref?.();
  if (suggestionsSyncTimer) clearInterval(suggestionsSyncTimer);
  suggestionsSyncTimer = setInterval(() => { void syncSuggestionsConfigurations(client); }, 60 * 1000);
  suggestionsSyncTimer.unref?.();
  if (pollsSyncTimer) clearInterval(pollsSyncTimer);
  pollsSyncTimer = setInterval(() => { void syncPollsConfigurations(client); }, 60 * 1000);
  pollsSyncTimer.unref?.();
  if (confessionsSyncTimer) clearInterval(confessionsSyncTimer);
  confessionsSyncTimer = setInterval(() => { void syncConfessionsConfigurations(client); }, 60 * 1000);
  confessionsSyncTimer.unref?.();
  if (minigamesSyncTimer) clearInterval(minigamesSyncTimer);
  minigamesSyncTimer = setInterval(() => { void syncMinigamesConfigurations(client); }, 60 * 1000);
  minigamesSyncTimer.unref?.();
  if (minigamesTimer) clearInterval(minigamesTimer);
  minigamesTimer = setInterval(() => { void processMinigameExpirations(client).catch(error => console.error("[MINIJUEGOS] Error expirando partidas:", error)); }, 60 * 1000);
  minigamesTimer.unref?.();
  if (pollsTimer) clearInterval(pollsTimer);
  pollsTimer = setInterval(() => { void processPollExpirations(client).catch(error => console.error("[ENCUESTAS] Error cerrando encuestas:", error)); }, 60 * 1000);
  pollsTimer.unref?.();
  if (applicationsTimer) clearInterval(applicationsTimer);
  applicationsTimer = setInterval(() => { void processApplicationInterviewReminders(client).catch(error => console.error("[POSTULACIONES] Error en recordatorios:", error)); }, 60 * 1000);
  applicationsTimer.unref?.();
  calendarSyncTimer = setInterval(() => { void syncCalendarConfigurations(client); }, 60000);
  calendarTimer.unref?.();
  if (remindersTimer) clearInterval(remindersTimer);
  remindersTimer = setInterval(() => { void processDueReminders(client).catch(error => console.error("[RECORDATORIOS] Error en el programador:", error)); }, 30000);
  remindersTimer.unref?.();
  if (remindersSyncTimer) clearInterval(remindersSyncTimer);
  remindersSyncTimer = setInterval(() => { void syncRemindersConfigurations(client); }, 60000);
  remindersSyncTimer.unref?.();
  calendarSyncTimer.unref?.();
  void processCalendarEvents(client).catch(error => console.error("[CALENDARIO] Error en el programador inicial:", error));
  afkSyncTimer = setInterval(() => { void syncAfkConfigurations(client); }, 60000);
  aiSyncTimer = setInterval(() => { void syncAiConfigurations(client); }, 60000);
  if (translationSyncTimer) clearInterval(translationSyncTimer);
  translationSyncTimer = setInterval(() => { void syncTranslationConfigurations(client); }, 60000);
  translationSyncTimer.unref?.();
  aiSyncTimer.unref?.();
  if (apiSyncTimer) clearInterval(apiSyncTimer);
  apiSyncTimer = setInterval(() => { void syncApiConfigurations(client); }, 60000);
  if (backupsSyncTimer) clearInterval(backupsSyncTimer);
  backupsSyncTimer = setInterval(() => { void syncBackupsConfigurations(client); }, 60000);
  backupsSyncTimer.unref?.();
  if (backupsTimer) clearInterval(backupsTimer);
  backupsTimer = setInterval(() => { void processScheduledBackups(client).catch(error => console.error("[COPIAS] Error en programador:", error)); }, 60000);
  backupsTimer.unref?.();
  if (birthdaysSyncTimer) clearInterval(birthdaysSyncTimer);
  birthdaysSyncTimer = setInterval(() => { void syncBirthdaysConfigurations(client); }, 60000);
  birthdaysSyncTimer.unref?.();
  if (birthdaysTimer) clearInterval(birthdaysTimer);
  birthdaysTimer = setInterval(() => { void processBirthdays(client).catch(error => console.error("[CUMPLEAÑOS] Error en el programador:", error)); }, 60000);
  birthdaysTimer.unref?.();
  if (birthdayRolesTimer) clearInterval(birthdayRolesTimer);
  birthdayRolesTimer = setInterval(() => { void processExpiredBirthdayRoles(client).catch(error => console.error("[CUMPLEAÑOS] Error retirando roles temporales:", error)); }, 60000);
  birthdayRolesTimer.unref?.();
  if (customCommandsSyncTimer) clearInterval(customCommandsSyncTimer);
  customCommandsSyncTimer = setInterval(() => { void syncCustomCommandsConfigurations(client); }, 60000);
  customCommandsSyncTimer.unref?.();
  if (diagnosticsSyncTimer) clearInterval(diagnosticsSyncTimer);
  diagnosticsSyncTimer = setInterval(() => { void syncDiagnosticsConfigurations(client); }, 60000);
  diagnosticsSyncTimer.unref?.();
  if (externalNotificationsSyncTimer) clearInterval(externalNotificationsSyncTimer);
  externalNotificationsSyncTimer = setInterval(() => { void syncExternalNotificationsConfigurations(client); }, 60000);
  externalNotificationsSyncTimer.unref?.();
  if (externalNotificationsTimer) clearInterval(externalNotificationsTimer);
  externalNotificationsTimer = setInterval(() => { void processExternalNotifications(client).catch(error => console.error("[NOTIFICACIONES EXTERNAS] Error en el programador:",error)); }, 5 * 60 * 1000);
  externalNotificationsTimer.unref?.();
  apiSyncTimer.unref?.();
  if (automationsSyncTimer) clearInterval(automationsSyncTimer);
  automationsSyncTimer = setInterval(() => { void syncAutomationConfigurations(client); }, 60000);
  automationsSyncTimer.unref?.();
  afkSyncTimer.unref?.();
  votesSyncTimer = setInterval(() => { void processVoteEvents(client); }, 30000);
  votesSyncTimer.unref?.();
  let votesConfigSyncTimer = setInterval(() => { void syncVotesConfigurations(); }, 60000);
  votesConfigSyncTimer.unref?.();
  economySyncTimer.unref?.();
  invitesSyncTimer.unref?.();
  if (voiceActivityTimer) clearInterval(voiceActivityTimer);
  if (roleSalaryTimer) clearInterval(roleSalaryTimer);
  void processVoiceActivityRewards(client);
  void processRoleSalaryPayments(client);
  roleSalaryTimer = setInterval(() => { void processRoleSalaryPayments(client); }, 60 * 60 * 1000);
  roleSalaryTimer.unref?.();
  voiceActivityTimer = setInterval(() => { void processVoiceActivityRewards(client); }, 60 * 1000);
  voiceActivityTimer.unref?.();
  if (marketAuctionTimer) clearInterval(marketAuctionTimer);
  if (boostersSyncTimer) clearInterval(boostersSyncTimer);
  if (lotteryTimer) clearInterval(lotteryTimer);
  void processExpiredMarketAuctions().catch(error => console.error("[MERCADO RPG · SUBASTAS] Error al procesar cierres:", error));
  marketAuctionTimer = setInterval(() => {
    void processExpiredMarketAuctions().catch(error => console.error("[MERCADO RPG · SUBASTAS] Error al procesar cierres:", error));
  }, 60 * 1000);
  marketAuctionTimer.unref?.();
  if (lotteryTimer) clearInterval(lotteryTimer);
  void processEconomyLottery();
  lotteryTimer = setInterval(() => { void processEconomyLottery(); }, 60 * 1000);
  lotteryTimer.unref?.();
  if (remindersSyncTimer) clearInterval(remindersSyncTimer);
  if (scheduledPostsSyncTimer) clearInterval(scheduledPostsSyncTimer);

  if (levelsSyncTimer) clearInterval(levelsSyncTimer);
  if (levelsAdminTimer) clearInterval(levelsAdminTimer);
  if (levelsDataTimer) clearInterval(levelsDataTimer);
  levelsSyncTimer = setInterval(() => {
    void syncLevelsConfigurations(client);
  }, 60 * 1000);
  levelsSyncTimer.unref?.();
  if (profilesSyncTimer) clearInterval(profilesSyncTimer);
  profilesSyncTimer = setInterval(() => { void syncProfilesConfigurations(client); }, 60 * 1000);
  profilesSyncTimer.unref?.();

  if (levelsAdminTimer) clearInterval(levelsAdminTimer);
  levelsAdminTimer = setInterval(() => { void processLevelsAdminActions(client); }, 30 * 1000);
  levelsAdminTimer.unref?.();
  if (levelsDataTimer) clearInterval(levelsDataTimer);
  levelsDataTimer = setInterval(() => { void processLevelsDataRequests(client); }, 5000);
  levelsDataTimer.unref?.();

  if (premiumSyncTimer) clearInterval(premiumSyncTimer);
  premiumSyncTimer = setInterval(() => {
    void syncPremiumEntitlements();
  }, PREMIUM_SYNC_INTERVAL);
  premiumSyncTimer.unref?.();

  if (audioConfigSyncTimer) clearInterval(audioConfigSyncTimer);
  if (starboardSyncTimer) clearInterval(starboardSyncTimer);
  audioConfigSyncTimer = setInterval(() => { void syncAudioConfigurations().catch(error => console.error("[AUDIO] Error sincronizando configuración:", error)); }, 60000);
  audioConfigSyncTimer.unref?.();
  if (staffStatisticsSyncTimer) clearInterval(staffStatisticsSyncTimer);
  staffStatisticsSyncTimer = setInterval(() => { void syncStaffStatisticsConfigurations(); }, 60000);
  staffStatisticsSyncTimer.unref?.();
  if (statsSyncTimer) clearInterval(statsSyncTimer);
  statsSyncTimer = setInterval(() => {
    void syncGlobalStats();
  }, STATS_SYNC_INTERVAL);
  statsSyncTimer.unref?.();
});

client.on("voiceServerUpdate", data => handleDiscordVoiceServerUpdate(data));

client.on("interactionCreate", (interaction) => {
  void handleHelpInteraction(interaction, helpModuleGroups).catch(error => console.error("[AYUDA] Error procesando comando:", error));
  void handleTemporaryVoiceInteraction(interaction).catch(error => console.error("[SALAS TEMPORALES] Error procesando comando:",error));
  void handleTranslationInteraction(interaction).catch(error => console.error("[TRADUCCIÓN] Error procesando interacción:",error));
  void handleCommunityRoleInteraction(interaction);
  void handleSanctionAppealsInteraction(interaction).catch(error => console.error("[APELACIONES] Error procesando interacción:", error));
  void handleStaffStatisticsInteraction(interaction).catch(error => console.error("[STAFF STATS] Error procesando comando:", error));
  void handleVerificationInteraction(interaction);
  void handleLevelsInteraction(interaction);
  void handleTicketsInteraction(interaction);
  void handlePartnersInteraction(interaction);
  void handleAlliancesInteraction(interaction);
  void handleAffiliationsInteraction(interaction);
  void handleTournamentsInteraction(interaction);
  void handleInvitesInteraction(interaction);
  void handleBumpInteraction(interaction);
  void handleBoostersInteraction(interaction).catch(error => console.error("[BOOSTERS] Error procesando comando:", error));
  void handleGiveawaysInteraction(interaction);
  void handleCalendarInteraction(interaction);
  void handleRemindersInteraction(interaction).catch(error => console.error("[RECORDATORIOS] Error procesando comando:", error));
  void handleScheduledPostsInteraction(interaction).catch(error => console.error("[PUBLICACIONES] Error procesando comando:", error));
  void handleTemporaryRolesInteraction(interaction);
  void handleAntiScamInteraction(interaction).catch(error => console.error("[ANTI-ESTAFAS] Error procesando comando:", error));
  void handleReportsInteraction(interaction).catch(error => console.error("[REPORTES] Error procesando comando:", error));
  void handleApplicationsInteraction(interaction).catch(error => console.error("[POSTULACIONES] Error procesando interacción:", error));
  void handleSuggestionsInteraction(interaction).catch(error => console.error("[SUGERENCIAS] Error procesando interacción:", error));
  void handlePollsInteraction(interaction).catch(error => console.error("[ENCUESTAS] Error procesando interacción:", error));
  void handleConfessionsInteraction(interaction).catch(error => console.error("[CONFESIONES] Error procesando interacción:", error));
  void handleMinigamesInteraction(interaction).catch(error => console.error("[MINIJUEGOS] Error procesando interacción:", error));
  void handleAfkInteraction(interaction).catch(error => console.error("[AFK] Error procesando comando:", error));
  void handleAiInteraction(interaction).catch(error => console.error("[IA] Error procesando comando:", error));
  void handleEconomyInteraction(interaction);
  void handleEconomyExtraInteraction(interaction);
  void handleEconomyCasinoInteraction(interaction);
  void handleEconomyRpgActivityInteraction(interaction);
  void handleEconomyRpgProfessionInteraction(interaction);
  void handleEconomyRpgMarketInteraction(interaction);
  void handleEconomyPetInteraction(interaction);
  void handleEconomyRpgItemsInteraction(interaction);
  void handleEconomyRpgBossInteraction(interaction);
  void handleEconomyRpgRaceInteraction(interaction);
  void handleEconomyLotteryInteraction(interaction);
  void handleEconomyRpgPetGameInteraction(interaction);
  void handleEconomyRpgRankingInteraction(interaction);
  void handleEconomyRpgStallInteraction(interaction);
  void handleAchievementsInteraction(interaction);
  void handleProfilesInteraction(interaction);
  void handleEconomyRpgCommunityInteraction(interaction).catch((error) => {
    console.error("[ECONOMÍA RPG · CLUBS/GÓLEMS] Error procesando comando:", error);
  });
  void handleMusicInteraction(interaction).catch(error => console.error("[MÚSICA] Error procesando comando:", error));
  void handleRadioFmInteraction(interaction).catch(error => console.error("[RADIO FM] Error procesando comando:", error));
  void handleBackupsInteraction(interaction).catch(error => console.error("[COPIAS] Error procesando comando:", error));
  void handleBirthdaysInteraction(interaction).catch(error => console.error("[CUMPLEAÑOS] Error procesando comando:", error));
  void handleCustomCommandsInteraction(interaction).catch(error => console.error("[COMANDOS PERSONALIZADOS] Error procesando interacción:",error));
  void handleDiagnosticsInteraction(interaction).catch(error => console.error("[DIAGNÓSTICO] Error procesando comando:",error));
  void handleModerationInteraction(interaction).catch((error) => {
    console.error("[MODERACIÓN] Error procesando comando:", error);
  });
});

client.on("messageReactionAdd", (reaction, user) => {
  void handleStarboardReaction(reaction, user, false);
  void handleCommunityRoleReactionAdd(reaction, user).catch(error => {
    console.error("[COMUNIDAD] Error asignando un rol por reacción:", error);
  });
});

client.on("messageReactionRemove", (reaction, user) => {
  void handleStarboardReaction(reaction, user, true);
  void handleCommunityRoleReactionRemove(reaction, user).catch(error => {
    console.error("[COMUNIDAD] Error retirando un rol por reacción:", error);
  });
});

client.on("messageUpdate", (oldMessage, newMessage) => {
  if (newMessage.guild) void dispatchApiEvent("message.update", newMessage.guild, { messageId: newMessage.id, channelId: newMessage.channelId, authorId: newMessage.author?.id || null });
  void logModerationMessageUpdate(oldMessage, newMessage).catch(error => {
    console.error("[MODERACIÓN] Error registrando mensaje editado:", error);
  });
});

client.on("messageDelete", (message) => {
  if (message.guild) void dispatchApiEvent("message.delete", message.guild, { messageId: message.id, channelId: message.channelId, authorId: message.author?.id || null });
  void logModerationMessageDelete(message).catch(error => {
    console.error("[MODERACIÓN] Error registrando mensaje eliminado:", error);
  });
});

client.on("messageCreate", (message) => {
  if (message.guild && !message.author.bot && !message.webhookId && !message.system) {
    void dispatchAutomationEvent(client, "message.contains", { guild: message.guild, member: message.member, user: message.author, message, channelId: message.channelId });
  }
  void handleAfkMessage(message);
  void awardMessageXp(message);
  void recordTicketActivity(message);
  void handlePartnerMessage(message).catch(error => console.error("[SOCIOS] Error procesando solicitud:", error));
  void handleAllianceMessage(message).catch(error => console.error("[ALIANZAS] Error procesando solicitud por mensaje:", error));
  void handleAffiliationMessage(message).catch(error => console.error("[AFILIACIONES] Error procesando solicitud por mensaje:", error));
  void handleBumpMessage(message);
  void handleAntiSpamMessage(message).catch(error => console.error("[ANTI-SPAM] Error procesando mensaje:", error));
  void handleAntiScamMessage(message).catch(error => console.error("[ANTI-ESTAFAS] Error analizando mensaje:", error));
  void rewardChatActivity(message);
  if (!message.author.bot && message.guildId && !message.webhookId && !message.system && message.content.trim().length >= 3) {
    void recordWeeklyMissionProgress({ guildId: message.guildId, userId: message.author.id, type: "messages" })
      .catch(error => console.error("[ECONOMÍA] Error registrando progreso de misión:", error));
  }
});

client.on("voiceStateUpdate", (oldState, newState) => {
  handleDiscordVoiceStateUpdate(oldState, newState);
  if (oldState.channelId !== newState.channelId) {
    const member = newState.member || oldState.member;
    const guild = newState.guild || oldState.guild;
    if (oldState.channelId) void dispatchAutomationEvent(client, "voice.leave", { guild, member, user: member?.user, channelId: oldState.channelId, oldState, newState });
    if (newState.channelId) void dispatchAutomationEvent(client, "voice.join", { guild, member, user: member?.user, channelId: newState.channelId, oldState, newState });
  }
  void handleTemporaryVoiceStateUpdate(oldState,newState);
  void handleRadioBotVoiceStateUpdate(oldState, newState, client).catch(error => console.error("[RADIO FM] Error revisando reconexión 24/7:", error));
  if (newState.channelId && (oldState.channelId !== newState.channelId || !oldState.channelId)) {
    void seedVoiceActivity(newState);
  }
});

client.on("guildMemberAdd", (member) => {
  void dispatchAutomationEvent(client, "member.join", { guild: member.guild, member, user: member.user });
  void dispatchApiEvent("member.join", member.guild, { member: { id: member.id, username: member.user?.username || "", bot: Boolean(member.user?.bot) } });
  void logModerationMemberEvent(member, true);
  void handleInviteMemberAdd(member);
  void handleCommunityMemberAdd(member);
  void handleVerificationMemberAdd(member);
  void handleAntiRaidMemberAdd(member).catch(error => console.error("[ANTI-RAID] Error procesando incorporación:", error));
  void (async () => {
    try {
      await updateGuildMemberCount(member.guild);
      await syncGlobalStats();
    } catch (error) {
      console.error("[GUILD] No se pudo actualizar el recuento de miembros:", error);
    }
  })();
});

client.on("guildMemberUpdate", (oldMember, newMember) => {
  void handleBoosterMemberUpdate(oldMember,newMember,client).catch(error => console.error("[BOOSTERS] Error procesando cambio de boost:",error));
  void logModerationRoleChange(oldMember, newMember).catch(error => console.error("[MODERACIÓN] Error registrando cambios de roles:", error));
  const oldFlags = oldMember.flags?.bitfield ?? 0;
  const newFlags = newMember.flags?.bitfield ?? 0;
  const onboardingChanged =
    oldFlags !== newFlags ||
    Boolean(oldMember.pending) !== Boolean(newMember.pending);

  // Avoid querying PostgreSQL for unrelated profile or role changes.
  if (onboardingChanged) {
    void handleCommunityPresentation(newMember);
  }
});

client.on("roleUpdate", (oldRole, newRole) => {
  void logModerationRolePermissionChange(oldRole, newRole).catch(error => {
    console.error("[MODERACIÓN] Error registrando cambios de permisos de rol:", error);
  });
});

client.on("guildMemberRemove", (member) => {
  void dispatchAutomationEvent(client, "member.leave", { guild: member.guild, member, user: member.user });
  void dispatchApiEvent("member.leave", member.guild, { member: { id: member.id, username: member.user?.username || "", bot: Boolean(member.user?.bot) } });
  void handleBoosterMemberRemove(member,client).catch(error => console.error("[BOOSTERS] Error cerrando boost al salir:",error));
  void logModerationMemberEvent(member, false);
  void handleInviteMemberRemove(member);
  void handleCommunityMemberRemove(member);
  void (async () => {
    try {
      await updateGuildMemberCount(member.guild);
      await syncGlobalStats();
    } catch (error) {
      console.error("[GUILD] No se pudo actualizar el recuento de miembros:", error);
    }
  })();
});

client.on("guildCreate", async (guild) => {
  try {
    await registerModerationGuildCommands(guild.id);
  } catch (error) {
    console.error(`[MODERACIÓN] No se pudieron registrar los comandos en el nuevo servidor ${guild.id}:`, error);
  }
  try {
    await registerGuild(guild);
    await initializeInviteTracking({ guilds: { cache: new Map([[guild.id, guild]]) } });
    await syncPremiumEntitlements();
    await syncGlobalStats();
  } catch (error) {
    console.error("[GUILD] Error al registrar nuevo servidor:", error);
  }
});

client.on("guildDelete", async (guild) => {
  try {
    await markGuildAsLeft(guild.id);
    await syncGlobalStats();
  } catch (error) {
    console.error("[GUILD] Error al registrar salida del servidor:", error);
  }
});

client.on("channelCreate", channel => {
  if (channel.guild) void dispatchApiEvent("channel.create", channel.guild, { channel: { id: channel.id, name: channel.name, type: channel.type } });
});
client.on("channelDelete", channel => {
  if (channel.guild) void dispatchApiEvent("channel.delete", channel.guild, { channel: { id: channel.id, name: channel.name, type: channel.type } });
});
client.on("guildAuditLogEntryCreate", (entry, guild) => {
  void logDiscordAuditEntry(entry, guild).catch(error => {
    console.error("[AUDITORÍA] Error registrando una acción de Discord:", error);
  });
});

client.on("roleCreate", role => {
  void dispatchApiEvent("role.create", role.guild, { role: { id: role.id, name: role.name, color: role.hexColor } });
});
client.on("roleDelete", role => {
  void dispatchApiEvent("role.delete", role.guild, { role: { id: role.id, name: role.name, color: role.hexColor } });
});

client.on("error", (error) => {
  console.error("[DISCORD] Error:", error);
});

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (audioConfigSyncTimer) clearInterval(audioConfigSyncTimer);
  if (statsSyncTimer) clearInterval(statsSyncTimer);
  if (premiumSyncTimer) clearInterval(premiumSyncTimer);
  if (communitySyncTimer) clearInterval(communitySyncTimer);
  if (communityChannelsSyncTimer) clearInterval(communityChannelsSyncTimer);
  if (levelsSyncTimer) clearInterval(levelsSyncTimer);
  if (ticketsSyncTimer) clearInterval(ticketsSyncTimer);
  if (ticketsSweepTimer) clearInterval(ticketsSweepTimer);
  if (ticketsCleanupTimer) clearInterval(ticketsCleanupTimer);
  if (alliancesSyncTimer) clearInterval(alliancesSyncTimer);
  if (affiliationsSyncTimer) clearInterval(affiliationsSyncTimer);
  if (tournamentsSyncTimer) clearInterval(tournamentsSyncTimer);
  if (affiliationsAutomationTimer) clearInterval(affiliationsAutomationTimer);
  if (invitesSyncTimer) clearInterval(invitesSyncTimer);
  if (verificationSyncTimer) clearInterval(verificationSyncTimer);
  if (moderationSyncTimer) clearInterval(moderationSyncTimer);
  if (temporaryBanTimer) clearInterval(temporaryBanTimer);
  if (bumpReminderTimer) clearInterval(bumpReminderTimer);
  if (vanityRefreshTimer) clearInterval(vanityRefreshTimer);
  if (marketAuctionTimer) clearInterval(marketAuctionTimer);
  if (boostersSyncTimer) clearInterval(boostersSyncTimer);
  if (afkSyncTimer) clearInterval(afkSyncTimer);
  if (aiSyncTimer) clearInterval(aiSyncTimer);
  if (giveawaysTimer) clearInterval(giveawaysTimer);
  if (giveawaysConfigSyncTimer) clearInterval(giveawaysConfigSyncTimer);
  if (calendarTimer) clearInterval(calendarTimer);
  if (calendarSyncTimer) clearInterval(calendarSyncTimer);

  if (temporaryRolesTimer) clearInterval(temporaryRolesTimer);
  if (temporaryRolesSyncTimer) clearInterval(temporaryRolesSyncTimer);
  if (antiScamSyncTimer) clearInterval(antiScamSyncTimer);
  if (reportsSyncTimer) clearInterval(reportsSyncTimer);
  if (applicationsSyncTimer) clearInterval(applicationsSyncTimer);
  if (applicationsTimer) clearInterval(applicationsTimer);
  if (suggestionsSyncTimer) clearInterval(suggestionsSyncTimer);
  if (pollsSyncTimer) clearInterval(pollsSyncTimer);
  if (pollsTimer) clearInterval(pollsTimer);
  if (confessionsSyncTimer) clearInterval(confessionsSyncTimer);
  if (minigamesSyncTimer) clearInterval(minigamesSyncTimer);
  if (minigamesTimer) clearInterval(minigamesTimer);

  if (automationsSyncTimer) clearInterval(automationsSyncTimer);
  if (staffStatisticsSyncTimer) clearInterval(staffStatisticsSyncTimer);
  if (translationSyncTimer) clearInterval(translationSyncTimer);
  if (backupsSyncTimer) clearInterval(backupsSyncTimer);
  if (backupsTimer) clearInterval(backupsTimer);
  if (birthdaysSyncTimer) clearInterval(birthdaysSyncTimer);
  if (birthdaysTimer) clearInterval(birthdaysTimer);
  if (birthdayRolesTimer) clearInterval(birthdayRolesTimer);
  if (customCommandsSyncTimer) clearInterval(customCommandsSyncTimer);
  if (diagnosticsSyncTimer) clearInterval(diagnosticsSyncTimer);
  if (externalNotificationsSyncTimer) clearInterval(externalNotificationsSyncTimer);
  if (externalNotificationsTimer) clearInterval(externalNotificationsTimer);
  if (profilesSyncTimer) clearInterval(profilesSyncTimer);
  if (remindersTimer) clearInterval(remindersTimer);
  if (remindersSyncTimer) clearInterval(remindersSyncTimer);
  if (scheduledPostsTimer) clearInterval(scheduledPostsTimer);
  if (scheduledPostsSyncTimer) clearInterval(scheduledPostsSyncTimer);
  if (starboardSyncTimer) clearInterval(starboardSyncTimer);
  if (temporaryVoiceSyncTimer) clearInterval(temporaryVoiceSyncTimer);
  console.log(`[NEXUS BOT] Cerrando por ${signal}...`);
  closeLavalink();
  client.destroy();

  try {
    await closeDatabase();
    process.exit(0);
  } catch (error) {
    console.error("[NEXUS BOT] Error al cerrar:", error);
    process.exit(1);
  }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

async function start() {
  try {
    await connectDatabase();
    await initializeDatabase();
    await migrateLegacyPublicBotData();
    await migrateLegacyModerationConfig();
    await initializeBackupsDatabase();
    await initializeCustomCommandsDatabase();
    await initializeDiagnosticsDatabase();
    await initializeExternalNotificationsDatabase();
    await initializeStarboardDatabase();
    await initializeTranslationDatabase();
    await initializeAudioDatabase();
    await initializeAlliancesDatabase();
    await initializeAffiliationsDatabase();
    await initializeTournamentsDatabase();
    await initializeBoostersDatabase();
    await initializeGiveawaysDatabase();
    await initializeCalendarDatabase();
    await initializeRemindersDatabase();
    await initializeScheduledPostsDatabase();
    await initializeTemporaryRolesDatabase();
    await initializeTemporaryVoiceDatabase();
    await initializeReportsDatabase();
    await initializeApplicationsDatabase();
    await initializeSuggestionsDatabase();
    await initializePollsDatabase();
    await initializeConfessionsDatabase();
    await initializeMinigamesDatabase();
    await initializeAfkDatabase();
    await initializeAiDatabase();
    await initializeApiDatabase();
    await initializeEconomyDatabase();
    await initializeBirthdaysDatabase();
    await initializeEconomyRpgDatabase();
    await client.login(env.discordToken);
  } catch (error) {
    console.error("[NEXUS BOT] No se pudo iniciar:", error);
    client.destroy();
    await closeDatabase().catch(console.error);
    process.exitCode = 1;
  }
}

void start();
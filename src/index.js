import { Client, GatewayIntentBits, Partials } from "discord.js";
import { env } from "./config/env.js";
import { initializeLavalink, handleDiscordRawPacket, closeLavalink, setLavalinkReadyHandler } from "./services/audio/lavalink.js";
import { musicCommandDefinitions, handleMusicInteraction } from "./services/music.js";
import { radioFmCommandDefinitions, handleRadioFmInteraction, restoreAlwaysOnRadios, handleRadioBotVoiceStateUpdate } from "./services/radio-fm.js";
import { syncAudioConfigurations } from "./services/audio-config-sync.js";
import {
  closeDatabase,
  connectDatabase
} from "./database/database.js";
import { initializeDatabase } from "./database/schema.js";
import { initializeBirthdaysDatabase } from "./database/birthdays.js";
import { initializeAudioDatabase } from "./database/audio.js";
import { initializeAlliancesDatabase } from "./database/alliances.js";
import { initializeAffiliationsDatabase } from "./database/affiliations.js";
import { initializeTournamentsDatabase } from "./database/tournaments.js";
import { initializeBoostersDatabase } from "./database/boosters.js";
import { initializeGiveawaysDatabase } from "./database/giveaways.js";
import { initializeCalendarDatabase } from "./database/calendar.js";
import { initializeTemporaryRolesDatabase } from "./database/temporary-roles.js";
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
import { processVoiceActivityRewards, rewardChatActivity, seedVoiceActivity } from "./services/economy-activity.js";
import { processRoleSalaryPayments } from "./services/economy-salaries.js";
import {
  markGuildAsLeft,
  registerGuild,
  updateGuildMemberCount
} from "./database/guilds.js";
import { publishGlobalStats } from "./services/control-stats.js";
import { syncPremiumEntitlements } from "./services/control-premium.js";
import { handleCommunityRoleInteraction, handleCommunityRoleReactionAdd, handleCommunityRoleReactionRemove } from "./services/community-role-interactions.js";
import { handleModerationInteraction, registerModerationCommands, logModerationMemberEvent, logModerationMessageUpdate, logModerationMessageDelete, logModerationRoleChange, logModerationRolePermissionChange, processExpiredTemporaryBans } from "./services/moderation.js";
import { syncModerationConfigurations } from "./services/moderation-config-sync.js";
import { handleAntiSpamMessage } from "./services/antispam.js";
import { handleAntiRaidMemberAdd, initializeAntiRaidLocks } from "./services/antiraid.js";
import { levelsCommandDefinitions, handleLevelsInteraction, awardMessageXp } from "./services/levels.js";
import { syncCommunityConfigurations } from "./services/community-config-sync.js";
import { syncLevelsConfigurations } from "./services/levels-config-sync.js";
import { processLevelsAdminActions } from "./services/levels-admin-sync.js";
import { processLevelsDataRequests } from "./services/levels-data-sync.js";
import { syncTicketsConfigurations } from "./services/tickets-config-sync.js";
import { syncPartnersConfigurations } from "./services/partners-config-sync.js";
import { syncAlliancesConfigurations } from "./services/alliances-config-sync.js";
import { syncAffiliationsConfigurations } from "./services/affiliations-config-sync.js";
import { syncTournamentsConfigurations } from "./services/tournaments-config-sync.js";
import { tournamentsCommandDefinitions, handleTournamentsInteraction } from "./services/tournaments.js";
import { alliancesCommandDefinitions, handleAlliancesInteraction } from "./services/alliances.js";
import { affiliationsCommandDefinitions, handleAffiliationsInteraction, runAffiliationsAutomations } from "./services/affiliations.js";
import { handlePartnerMessage, handlePartnersInteraction, processPartnerRenewals } from "./services/partners.js";
import { syncInvitesConfigurations } from "./services/invites-config-sync.js";
import { syncEconomyConfigurations } from "./services/economy-config-sync.js";
import { syncVerificationConfigurations } from "./services/verification-config-sync.js";
import { handleVerificationInteraction, handleVerificationMemberAdd } from "./services/verification.js";
import { handleInviteMemberAdd, handleInviteMemberRemove, handleInvitesInteraction, initializeInviteTracking, refreshVanityProgress, refreshInviteRewardRoles, refreshInviteMilestoneRewards, invitesCommandDefinitions } from "./services/invites.js";
import { handleTicketsInteraction, processInactiveTickets, processRatedTicketCleanup, recordTicketActivity, ticketsCommandDefinitions } from "./services/tickets.js";
import { syncCommunityChannels } from "./services/community-channel-sync.js";
import { bumpCommandDefinitions, handleBumpInteraction, handleBumpMessage, refreshBumpMilestoneRewards } from "./services/bump.js";
import { syncBumpConfigurations } from "./services/bump-config-sync.js";
import { syncBoostersConfigurations } from "./services/boosters-config-sync.js";
import { boostersCommandDefinitions, handleBoosterMemberUpdate, handleBoosterMemberRemove, handleBoostersInteraction } from "./services/boosters.js";
import { giveawaysCommandDefinitions, handleGiveawaysInteraction, processDueGiveaways } from "./services/giveaways.js";
import { syncGiveawaysConfigurations } from "./services/giveaways-config-sync.js";
import { calendarCommandDefinitions, handleCalendarInteraction, processCalendarEvents } from "./services/calendar.js";
import { syncCalendarConfigurations } from "./services/calendar-config-sync.js";
import { temporaryRolesCommandDefinitions, handleTemporaryRolesInteraction, processExpiredTemporaryRoles } from "./services/temporary-roles.js";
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
import { syncAiConfigurations } from "./services/ai-config-sync.js";
import { initializeApiDatabase } from "./database/api.js";
import { syncApiConfigurations } from "./services/api-config-sync.js";
import { dispatchApiEvent } from "./services/api.js";
import { birthdaysCommandDefinitions, handleBirthdaysInteraction, syncBirthdaysConfigurations, processBirthdays, processExpiredBirthdayRoles } from "./services/birthdays.js";
import { syncVotesConfigurations } from "./services/votes-config-sync.js";
import {
  handleCommunityMemberAdd,
  handleCommunityMemberRemove,
  handleCommunityPresentation
} from "./services/community-events.js";

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildInvites, GatewayIntentBits.GuildVoiceStates],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User]
});

const STATS_SYNC_INTERVAL = 15 * 60 * 1000;
const PREMIUM_SYNC_INTERVAL = 5 * 60 * 1000;
let statsSyncTimer = null;
let audioConfigSyncTimer = null;
let premiumSyncTimer = null;
let communitySyncTimer = null;
let communityChannelsSyncTimer = null;
let levelsSyncTimer = null;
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
let boostersSyncTimer = null;
let giveawaysTimer = null;
let giveawaysConfigSyncTimer = null;
let calendarTimer = null;
let calendarSyncTimer = null;
let temporaryRolesTimer = null;
let temporaryRolesSyncTimer = null;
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
let apiSyncTimer = null;
let birthdaysSyncTimer = null;
let birthdaysTimer = null;
let birthdayRolesTimer = null;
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
    await registerModerationCommands([...levelsCommandDefinitions, ...ticketsCommandDefinitions, ...invitesCommandDefinitions, ...economyCommandDefinitions, ...economyExtraCommandDefinitions, ...economyCasinoCommandDefinitions, ...economyRpgActivityCommandDefinitions, ...economyRpgProfessionCommandDefinitions, ...economyRpgMarketCommandDefinitions, ...economyPetCommandDefinitions, ...economyRpgCommunityCommandDefinitions, ...economyRpgItemsCommandDefinitions, ...economyRpgBossCommandDefinitions, ...economyRpgRaceCommandDefinitions, ...economyLotteryCommandDefinitions, ...economyRpgPetGameCommandDefinitions, ...economyRpgRankingCommandDefinitions, ...economyRpgStallCommandDefinitions, ...achievementsCommandDefinitions, ...bumpCommandDefinitions, ...alliancesCommandDefinitions, ...affiliationsCommandDefinitions, ...tournamentsCommandDefinitions, ...boostersCommandDefinitions, ...giveawaysCommandDefinitions, ...calendarCommandDefinitions, ...temporaryRolesCommandDefinitions, ...antiScamCommandDefinitions, ...reportsCommandDefinitions, ...applicationsCommandDefinitions, ...suggestionsCommandDefinitions, ...pollsCommandDefinitions, ...confessionsCommandDefinitions, ...minigamesCommandDefinitions, ...afkCommandDefinitions, ...aiCommandDefinitions, ...musicCommandDefinitions, ...radioFmCommandDefinitions, ...birthdaysCommandDefinitions]);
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
  await syncPremiumEntitlements();
  await syncAudioConfigurations().catch(error => console.error("[AUDIO] Error sincronizando configuración:", error));
  await syncCommunityConfigurations(readyClient);
  await syncLevelsConfigurations(readyClient);
  await processLevelsAdminActions(readyClient);
  await processLevelsDataRequests(readyClient);
  await syncTicketsConfigurations(readyClient);
  await syncPartnersConfigurations();
  await syncAlliancesConfigurations(readyClient);
  await syncAffiliationsConfigurations(readyClient);
  await syncTournamentsConfigurations(readyClient);
  await syncGiveawaysConfigurations(readyClient);
  await syncCalendarConfigurations(readyClient);
  await syncTemporaryRolesConfigurations(readyClient);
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
  await syncBoostersConfigurations();
  await syncVotesConfigurations();
  await syncAfkConfigurations(readyClient);
  await syncAiConfigurations(readyClient);
  await syncApiConfigurations(readyClient);
  await syncBirthdaysConfigurations(readyClient);
  await processBirthdays(readyClient).catch(error => console.error("[CUMPLEAÑOS] Error en ejecución inicial:", error));
  await processExpiredBirthdayRoles(readyClient).catch(error => console.error("[CUMPLEAÑOS] Error limpiando roles:", error));
  await processVoteEvents(readyClient);
  await initializeInviteTracking(readyClient);
  await refreshVanityProgress(readyClient);
  await processInactiveTickets(readyClient);
  await processRatedTicketCleanup(readyClient);
  await syncCommunityChannels(readyClient);

  if (communitySyncTimer) clearInterval(communitySyncTimer);
  if (communityChannelsSyncTimer) clearInterval(communityChannelsSyncTimer);
  // Revisa cambios de Comunidad sin saturar Discord ni NEXUS CONTROL.
  // Los cambios del panel se aplican en un máximo aproximado de un minuto.
  communitySyncTimer = setInterval(() => {
    void syncCommunityConfigurations(client);
  }, 60 * 1000);
  communitySyncTimer.unref?.();

  if (communityChannelsSyncTimer) clearInterval(communityChannelsSyncTimer);
  communityChannelsSyncTimer = setInterval(() => {
    void syncCommunityChannels(client);
  }, 60 * 1000);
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
  boostersSyncTimer = setInterval(() => { void syncBoostersConfigurations(); }, 60 * 1000);
  boostersSyncTimer.unref?.();
  if (votesSyncTimer) clearInterval(votesSyncTimer);
  if (afkSyncTimer) clearInterval(afkSyncTimer);
  if (aiSyncTimer) clearInterval(aiSyncTimer);
  if (apiSyncTimer) clearInterval(apiSyncTimer);
  if (birthdaysSyncTimer) clearInterval(birthdaysSyncTimer);
  if (birthdaysTimer) clearInterval(birthdaysTimer);
  if (birthdayRolesTimer) clearInterval(birthdayRolesTimer);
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
  if (temporaryRolesTimer) clearInterval(temporaryRolesTimer);
  if (temporaryRolesSyncTimer) clearInterval(temporaryRolesSyncTimer);
  temporaryRolesTimer = setInterval(() => { void processExpiredTemporaryRoles(client).catch(error => console.error("[ROLES TEMPORALES] Error en expiraciones:", error)); }, 60 * 1000);
  temporaryRolesSyncTimer = setInterval(() => { void syncTemporaryRolesConfigurations(client); }, 60 * 1000);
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
  calendarSyncTimer.unref?.();
  void processCalendarEvents(client).catch(error => console.error("[CALENDARIO] Error en el programador inicial:", error));
  afkSyncTimer = setInterval(() => { void syncAfkConfigurations(client); }, 60000);
  aiSyncTimer = setInterval(() => { void syncAiConfigurations(client); }, 60000);
  aiSyncTimer.unref?.();
  if (apiSyncTimer) clearInterval(apiSyncTimer);
  apiSyncTimer = setInterval(() => { void syncApiConfigurations(client); }, 60000);
  if (birthdaysSyncTimer) clearInterval(birthdaysSyncTimer);
  birthdaysSyncTimer = setInterval(() => { void syncBirthdaysConfigurations(client); }, 60000);
  birthdaysSyncTimer.unref?.();
  if (birthdaysTimer) clearInterval(birthdaysTimer);
  birthdaysTimer = setInterval(() => { void processBirthdays(client).catch(error => console.error("[CUMPLEAÑOS] Error en el programador:", error)); }, 60000);
  birthdaysTimer.unref?.();
  if (birthdayRolesTimer) clearInterval(birthdayRolesTimer);
  birthdayRolesTimer = setInterval(() => { void processExpiredBirthdayRoles(client).catch(error => console.error("[CUMPLEAÑOS] Error retirando roles temporales:", error)); }, 60000);
  birthdayRolesTimer.unref?.();
  apiSyncTimer.unref?.();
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

  if (levelsSyncTimer) clearInterval(levelsSyncTimer);
  if (levelsAdminTimer) clearInterval(levelsAdminTimer);
  if (levelsDataTimer) clearInterval(levelsDataTimer);
  levelsSyncTimer = setInterval(() => {
    void syncLevelsConfigurations(client);
  }, 60 * 1000);
  levelsSyncTimer.unref?.();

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
  audioConfigSyncTimer = setInterval(() => { void syncAudioConfigurations().catch(error => console.error("[AUDIO] Error sincronizando configuración:", error)); }, 60000);
  audioConfigSyncTimer.unref?.();
  if (statsSyncTimer) clearInterval(statsSyncTimer);
  statsSyncTimer = setInterval(() => {
    void syncGlobalStats();
  }, STATS_SYNC_INTERVAL);
  statsSyncTimer.unref?.();
});

client.on("raw", packet => handleDiscordRawPacket(packet));

client.on("interactionCreate", (interaction) => {
  void handleCommunityRoleInteraction(interaction);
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
  void handleEconomyRpgCommunityInteraction(interaction).catch((error) => {
    console.error("[ECONOMÍA RPG · CLUBS/GÓLEMS] Error procesando comando:", error);
  });
  void handleMusicInteraction(interaction).catch(error => console.error("[MÚSICA] Error procesando comando:", error));
  void handleRadioFmInteraction(interaction).catch(error => console.error("[RADIO FM] Error procesando comando:", error));
  void handleBirthdaysInteraction(interaction).catch(error => console.error("[CUMPLEAÑOS] Error procesando comando:", error));
  void handleModerationInteraction(interaction).catch((error) => {
    console.error("[MODERACIÓN] Error procesando comando:", error);
  });
});

client.on("messageReactionAdd", (reaction, user) => {
  void handleCommunityRoleReactionAdd(reaction, user).catch(error => {
    console.error("[COMUNIDAD] Error asignando un rol por reacción:", error);
  });
});

client.on("messageReactionRemove", (reaction, user) => {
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
  void handleAfkMessage(message);
  void awardMessageXp(message);
  void recordTicketActivity(message);
  void handlePartnerMessage(message).catch(error => console.error("[SOCIOS] Error procesando solicitud:", error));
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
  void handleRadioBotVoiceStateUpdate(oldState, newState, client).catch(error => console.error("[RADIO FM] Error revisando reconexión 24/7:", error));
  if (newState.channelId && (oldState.channelId !== newState.channelId || !oldState.channelId)) {
    void seedVoiceActivity(newState);
  }
});

client.on("guildMemberAdd", (member) => {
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
    await initializeAudioDatabase();
    await initializeAlliancesDatabase();
    await initializeAffiliationsDatabase();
    await initializeTournamentsDatabase();
    await initializeBoostersDatabase();
    await initializeGiveawaysDatabase();
    await initializeCalendarDatabase();
    await initializeTemporaryRolesDatabase();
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
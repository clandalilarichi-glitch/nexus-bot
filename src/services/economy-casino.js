import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder } from "discord.js";
import { settleGlobalCasinoBet } from "../database/economy-rpg.js";
import { pool } from "../database/database.js";

const MAX_CASINO_BET = 100000;

function drawCard() {
  const value = Math.floor(Math.random() * 13) + 1;
  return { value: Math.min(value, 10), label: value === 1 ? "A" : value > 10 ? ["J", "Q", "K"][value - 11] : String(value) };
}

function handValue(cards) {
  let total = cards.reduce((sum, card) => sum + card.value, 0);
  let aces = cards.filter(card => card.label === "A").length;
  while (aces > 0 && total + 10 <= 21) {
    total += 10;
    aces--;
  }
  return total;
}

function playBlackjack() {
  const player = [drawCard(), drawCard()];
  const dealer = [drawCard(), drawCard()];
  let playerTotal = handValue(player);
  let dealerTotal = handValue(dealer);
  while (dealerTotal < 17) {
    dealer.push(drawCard());
    dealerTotal = handValue(dealer);
  }
  const playerNatural = player.length === 2 && playerTotal === 21;
  const dealerNatural = dealer.length === 2 && dealerTotal === 21;
  let multiplier = 0;
  let outcome;
  if (playerNatural && !dealerNatural) { multiplier = 2.5; outcome = "¡Blackjack natural!"; }
  else if (dealerNatural && !playerNatural) { multiplier = 0; outcome = "La banca consigue blackjack."; }
  else if (playerTotal > 21) { multiplier = 0; outcome = "Te has pasado de 21."; }
  else if (dealerTotal > 21 || playerTotal > dealerTotal) { multiplier = 2; outcome = "¡Has ganado a la banca!"; }
  else if (playerTotal === dealerTotal) { multiplier = 1; outcome = "Empate: recuperas tu apuesta."; }
  else { multiplier = 0; outcome = "La banca gana esta ronda."; }
  return { multiplier, description: outcome + "\nTus cartas: " + player.map(card => card.label).join(" ") +
    " (" + playerTotal + ") · Banca: " + dealer.map(card => card.label).join(" ") + " (" + dealerTotal + ")" };
}

function playGame(game, choice) {
  if (game === "slots") {
    const symbols = ["🍒", "🍋", "🍇", "🔔", "⭐", "💎"];
    const reels = Array.from({ length: 3 }, () => symbols[Math.floor(Math.random() * symbols.length)]);
    const allMatch = reels.every(symbol => symbol === reels[0]);
    const pair = new Set(reels).size === 2;
    return {
      multiplier: allMatch ? (reels[0] === "💎" ? 10 : 5) : pair ? 1.5 : 0,
      description: reels.join(" | ") + (allMatch ? "\n¡Tres símbolos iguales!" : pair ? "\n¡Dos símbolos iguales!" : "\nNo ha habido combinación.")
    };
  }
  if (game === "roulette") {
    const valid = ["red", "black", "green"];
    if (!valid.includes(choice)) return { error: "En la ruleta, la opción debe ser red, black o green." };
    const number = Math.floor(Math.random() * 37);
    const color = number === 0 ? "green" : number % 2 === 0 ? "black" : "red";
    const multiplier = color === choice ? (choice === "green" ? 14 : 2) : 0;
    return { multiplier, description: "La ruleta cae en **" + number + " (" + color + ")**. Tu apuesta: **" + choice + "**." };
  }
  if (game === "dice") {
    const guess = Number(choice);
    if (!Number.isInteger(guess) || guess < 1 || guess > 6) return { error: "En los dados, la opción debe ser un número del 1 al 6." };
    const roll = Math.floor(Math.random() * 6) + 1;
    return { multiplier: roll === guess ? 5 : 0, description: "El dado muestra **" + roll + "**. Tu número: **" + guess + "**." };
  }
  if (game === "blackjack") return playBlackjack();
  return { error: "Juego no reconocido." };
}

export const economyCasinoCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("casino")
    .setDescription("Juega al casino con tus monedas virtuales.")
    .addSubcommand(subcommand => subcommand.setName("tragaperras")
      .setDescription("Juega a la máquina tragaperras.")
      .addIntegerOption(option => option.setName("apuesta").setDescription("Cantidad de monedas virtuales.")
        .setMinValue(1).setMaxValue(MAX_CASINO_BET).setRequired(true)))
    .addSubcommand(subcommand => subcommand.setName("ruleta")
      .setDescription("Apuesta al color de la ruleta.")
      .addIntegerOption(option => option.setName("apuesta").setDescription("Cantidad de monedas virtuales.")
        .setMinValue(1).setMaxValue(MAX_CASINO_BET).setRequired(true))
      .addStringOption(option => option.setName("color").setDescription("Color al que quieres apostar.")
        .setRequired(true)
        .addChoices(
          { name: "Rojo", value: "red" },
          { name: "Negro", value: "black" },
          { name: "Verde (0)", value: "green" }
        )))
    .addSubcommand(subcommand => subcommand.setName("blackjack")
      .setDescription("Juega una mano de blackjack contra la banca.")
      .addIntegerOption(option => option.setName("apuesta").setDescription("Cantidad de monedas virtuales.")
        .setMinValue(1).setMaxValue(MAX_CASINO_BET).setRequired(true)))
    .addSubcommand(subcommand => subcommand.setName("dados")
      .setDescription("Apuesta al resultado de un dado.")
      .addIntegerOption(option => option.setName("apuesta").setDescription("Cantidad de monedas virtuales.")
        .setMinValue(1).setMaxValue(MAX_CASINO_BET).setRequired(true))
      .addIntegerOption(option => option.setName("numero").setDescription("Número que crees que saldrá.")
        .setMinValue(1).setMaxValue(6).setRequired(true)))
    .addSubcommand(subcommand => subcommand.setName("jugar")
      .setDescription("Elige un juego del casino.")
      .addStringOption(option => option.setName("juego").setDescription("Juego al que quieres jugar.")
        .setRequired(true)
        .addChoices(
          { name: "Tragaperras", value: "slots" },
          { name: "Ruleta", value: "roulette" },
          { name: "Blackjack", value: "blackjack" },
          { name: "Dados", value: "dice" }
        ))
      .addIntegerOption(option => option.setName("apuesta").setDescription("Cantidad de monedas virtuales.")
        .setMinValue(1).setMaxValue(MAX_CASINO_BET).setRequired(true))
      .addStringOption(option => option.setName("opcion").setDescription("Ruleta: red/black/green · Dados: número del 1 al 6.")
        .setRequired(false).setMaxLength(10)))
    .addSubcommand(subcommand => subcommand.setName("ranking")
      .setDescription("Muestra el ranking de resultados netos del casino en este servidor."))
    .addSubcommand(subcommand => subcommand.setName("estadisticas")
      .setDescription("Consulta tus estadísticas personales del casino."))
    .toJSON()
];

async function handleCasinoRanking(interaction) {
  await interaction.deferReply();
  const result = await pool.query(
    `SELECT user_id,
            COUNT(*)::integer AS rounds,
            SUM(COALESCE(NULLIF(metadata->>'bet',''),'0')::bigint) AS total_bet,
            SUM(COALESCE(NULLIF(metadata->>'payout',''),'0')::bigint) AS total_payout,
            SUM(COALESCE(NULLIF(metadata->>'payout',''),'0')::bigint -
                COALESCE(NULLIF(metadata->>'bet',''),'0')::bigint) AS net
     FROM economy_global_transactions
     WHERE transaction_type='casino_play' AND source_guild_id=$1
     GROUP BY user_id
     ORDER BY net DESC, rounds DESC
     LIMIT 10`,
    [interaction.guildId]
  );
  if (!result.rowCount) {
    await editReplyEmbed(interaction, { content: "Todavía no hay partidas registradas en el casino de este servidor." });
    return;
  }
  const lines = result.rows.map((row, index) =>
    (index + 1) + ". <@" + row.user_id + "> — **" + Number(row.net).toLocaleString("es-ES") +
    " 🪙 netas** · " + Number(row.rounds).toLocaleString("es-ES") + " partidas"
  );
  await editReplyEmbed(interaction, {
    content: "**🏆 Ranking NEXUS CASINO · Este servidor**\n\n" + lines.join("\n"),
    allowedMentions: { parse: [] }
  });
}

async function handleCasinoStats(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const result = await pool.query(
    `SELECT COUNT(*)::integer AS rounds,
            COALESCE(SUM(COALESCE(NULLIF(metadata->>'bet',''),'0')::bigint),0) AS total_bet,
            COALESCE(SUM(COALESCE(NULLIF(metadata->>'payout',''),'0')::bigint),0) AS total_payout,
            COALESCE(SUM(COALESCE(NULLIF(metadata->>'payout',''),'0')::bigint -
                         COALESCE(NULLIF(metadata->>'bet',''),'0')::bigint),0) AS net
     FROM economy_global_transactions
     WHERE transaction_type='casino_play' AND user_id=$1 AND source_guild_id=$2`,
    [interaction.user.id, interaction.guildId]
  );
  const stats = result.rows[0];
  const games = await pool.query(
    `SELECT metadata->>'game' AS game, COUNT(*)::integer AS rounds
     FROM economy_global_transactions
     WHERE transaction_type='casino_play' AND user_id=$1 AND source_guild_id=$2
     GROUP BY metadata->>'game' ORDER BY rounds DESC`,
    [interaction.user.id, interaction.guildId]
  );
  const gameLabels = { slots: "Tragaperras", roulette: "Ruleta", blackjack: "Blackjack", dice: "Dados" };
  const gameSummary = games.rows.map(row => (gameLabels[row.game] || row.game) + ": " + row.rounds).join(" · ");
  await editReplyEmbed(interaction, {
    content: "**📊 Tus estadísticas del casino**\nPartidas: **" + Number(stats.rounds).toLocaleString("es-ES") +
      "**\nTotal apostado: **" + Number(stats.total_bet).toLocaleString("es-ES") +
      " 🪙**\nPremios recibidos: **" + Number(stats.total_payout).toLocaleString("es-ES") +
      " 🪙**\nBalance neto: **" + Number(stats.net).toLocaleString("es-ES") +
      " 🪙**" + (gameSummary ? "\nJuegos: " + gameSummary : ""),
    allowedMentions: { parse: [] }
  });
}

export async function handleEconomyCasinoInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild() || interaction.commandName !== "casino") return;
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === "ranking") {
    try { await handleCasinoRanking(interaction); }
    catch (error) {
      console.error("[ECONOMÍA] Error en ranking de casino:", error);
      if (interaction.deferred || interaction.replied) await followUpEmbed(interaction, { content: "No se pudo consultar el ranking del casino.", ephemeral: true }).catch(() => {});
      else await replyEmbed(interaction, { content: "No se pudo consultar el ranking del casino.", ephemeral: true }).catch(() => {});
    }
    return;
  }
  if (subcommand === "estadisticas") {
    try { await handleCasinoStats(interaction); }
    catch (error) {
      console.error("[ECONOMÍA] Error en estadísticas de casino:", error);
      if (interaction.deferred || interaction.replied) await followUpEmbed(interaction, { content: "No se pudieron consultar tus estadísticas del casino.", ephemeral: true }).catch(() => {});
      else await replyEmbed(interaction, { content: "No se pudieron consultar tus estadísticas del casino.", ephemeral: true }).catch(() => {});
    }
    return;
  }

  const gameBySubcommand = {
    tragaperras: "slots",
    ruleta: "roulette",
    blackjack: "blackjack",
    dados: "dice"
  };
  let game = gameBySubcommand[subcommand];
  let choice = "";
  if (subcommand === "jugar") {
    game = interaction.options.getString("juego", true);
    choice = (interaction.options.getString("opcion") || "").trim().toLowerCase();
  } else if (subcommand === "ruleta") {
    choice = interaction.options.getString("color", true);
  } else if (subcommand === "dados") {
    choice = String(interaction.options.getInteger("numero", true));
  }
  if (!game) return;

  try {
    const bet = interaction.options.getInteger("apuesta", true);
    await interaction.deferReply();
    const outcome = playGame(game, choice);
    if (outcome.error) {
      await editReplyEmbed(interaction, { content: outcome.error });
      return;
    }

    const payout = Math.floor(bet * outcome.multiplier);
    const settled = await settleGlobalCasinoBet({
      userId: interaction.user.id,
      bet,
      payout,
      game,
      choice,
      sourceGuildId: interaction.guildId,
      idempotencyKey: "casino:" + interaction.id
    });
    if (!settled.success) {
      await editReplyEmbed(interaction, {
        content: "No tienes suficientes monedas para esa apuesta. Tu saldo global es **" +
          settled.balance.toLocaleString("es-ES") + " 🪙**."
      });
      return;
    }

    const status = settled.net > 0 ? "🎉 Has ganado **" + settled.net.toLocaleString("es-ES") + " 🪙** netas." :
      settled.net < 0 ? "Has perdido **" + Math.abs(settled.net).toLocaleString("es-ES") + " 🪙**." :
      "Has recuperado exactamente tu apuesta.";
    const gameNames = { slots: "TRAGAPERRAS", roulette: "RULETA", blackjack: "BLACKJACK", dice: "DADOS" };
    await editReplyEmbed(interaction, {
      content: "**🎰 NEXUS CASINO · " + (gameNames[game] || game.toUpperCase()) + "**\n" + outcome.description +
        "\n\n" + status + "\nSaldo actual: **" + settled.balanceAfter.toLocaleString("es-ES") + " 🪙**.",
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    console.error("[ECONOMÍA] Error en casino:", error);
    const message = "No se pudo completar la partida. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) {
      await followUpEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    } else {
      await replyEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    }
  }
}

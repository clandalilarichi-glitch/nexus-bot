import { SlashCommandBuilder } from "discord.js";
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
    .addStringOption(option => option.setName("juego").setDescription("Juego al que quieres jugar.")
      .setRequired(true)
      .addChoices(
        { name: "Tragaperras", value: "slots" },
        { name: "Ruleta", value: "roulette" },
        { name: "Blackjack", value: "blackjack" },
        { name: "Dados", value: "dice" }
      ))
    .addIntegerOption(option => option.setName("apuesta").setDescription("Cantidad de monedas que quieres apostar.")
      .setMinValue(1).setMaxValue(MAX_CASINO_BET).setRequired(true))
    .addStringOption(option => option.setName("opcion").setDescription("Ruleta: red/black/green · Dados: número del 1 al 6.")
      .setRequired(false).setMaxLength(10))
    .toJSON()
];

export async function handleEconomyCasinoInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild() || interaction.commandName !== "casino") return;
  try {
    const game = interaction.options.getString("juego", true);
    const bet = interaction.options.getInteger("apuesta", true);
    const choice = (interaction.options.getString("opcion") || "").trim().toLowerCase();
    const outcome = playGame(game, choice);
    if (outcome.error) {
      await interaction.reply({ content: outcome.error, ephemeral: true });
      return;
    }

    const client = await pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2) ON CONFLICT (guild_id,user_id) DO NOTHING",
        [interaction.guildId, interaction.user.id]
      );
      const wallet = await client.query(
        "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
        [interaction.guildId, interaction.user.id]
      );
      const balanceBefore = Number(wallet.rows[0].balance);
      if (balanceBefore < bet) {
        await client.query("ROLLBACK");
        await interaction.reply({ content: "No tienes suficientes monedas para esa apuesta. Tu saldo es **" +
          balanceBefore.toLocaleString("es-ES") + " 🪙**.", ephemeral: true });
        return;
      }

      const payout = Math.floor(bet * outcome.multiplier);
      const balanceAfter = balanceBefore - bet + payout;
      if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw new Error("Saldo de casino no válido.");
      const transactionDelta = payout - bet;
      if (transactionDelta !== 0) {
        await client.query(
          `INSERT INTO economy_transactions
           (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
           VALUES ($1,$2,$3,$4,'casino_play',$5,$6::jsonb)`,
          [interaction.guildId, interaction.user.id, transactionDelta, balanceAfter, "casino:" + interaction.id,
            JSON.stringify({ game, bet, payout, multiplier: outcome.multiplier, choice })]
        );
      }
      await client.query(
        `UPDATE economy_wallets SET balance=$3,
          lifetime_earned=lifetime_earned+$4,
          lifetime_spent=lifetime_spent+$5,
          updated_at=NOW()
         WHERE guild_id=$1 AND user_id=$2`,
        [interaction.guildId, interaction.user.id, balanceAfter, payout, bet]
      );
      await client.query(
        `INSERT INTO economy_claims (guild_id,user_id,claim_type,claim_key,reward_amount)
         VALUES ($1,$2,'casino',$3,$4)`,
        [interaction.guildId, interaction.user.id, "casino:" + interaction.id, payout]
      );
      await client.query("COMMIT");
      result = { payout, balanceAfter, net: transactionDelta };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    const status = result.net > 0 ? "🎉 Has ganado **" + result.net.toLocaleString("es-ES") + " 🪙** netas." :
      result.net < 0 ? "Has perdido **" + Math.abs(result.net).toLocaleString("es-ES") + " 🪙**." :
      "Has recuperado exactamente tu apuesta.";
    await interaction.reply({
      content: "**🎰 NEXUS CASINO · " + game.toUpperCase() + "**\n" + outcome.description +
        "\n\n" + status + "\nSaldo actual: **" + result.balanceAfter.toLocaleString("es-ES") + " 🪙**.",
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    console.error("[ECONOMÍA] Error en casino:", error);
    const message = "No se pudo completar la partida. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) await interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
    else await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
  }
}

import { EmbedBuilder, PermissionsBitField, SlashCommandBuilder } from "discord.js";

const MAX_EMBED_DESCRIPTION = 3900;
const normalize = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es");

export const helpCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("help")
    .setDescription("Consulta los comandos de NEXUS BOT y sus módulos.")
    .addStringOption(option =>
      option
        .setName("modulo")
        .setDescription("Módulo cuyos comandos quieres consultar.")
        .setRequired(false)
        .setAutocomplete(true)
    )
    .toJSON()
];

function permissionText(command) {
  if (!command.default_member_permissions) return "";
  try {
    const labels = {
      Administrator: "Administrador",
      ModerateMembers: "Moderar miembros",
      KickMembers: "Expulsar miembros",
      BanMembers: "Banear miembros",
      ManageGuild: "Gestionar servidor",
      ManageMessages: "Gestionar mensajes",
      ManageRoles: "Gestionar roles",
      ManageChannels: "Gestionar canales"
    };
    const permissions = new PermissionsBitField(BigInt(command.default_member_permissions)).toArray();
    return permissions.map(permission => labels[permission] ?? permission).join(", ");
  } catch {
    return "";
  }
}

function optionSyntax(option) {
  const name = option.name;
  return option.required ? `<${name}>` : `[${name}]`;
}

function commandLines(command) {
  const lines = [];
  const options = Array.isArray(command.options) ? command.options : [];
  const subcommands = options.filter(option => option.type === 1);
  const groups = options.filter(option => option.type === 2);

  if (subcommands.length || groups.length) {
    for (const group of groups) {
      for (const subcommand of group.options ?? []) {
        const args = (subcommand.options ?? []).map(optionSyntax).join(" ");
        lines.push({
          name: `/${command.name} ${group.name} ${subcommand.name}`,
          description: subcommand.description || command.description || "Sin descripción.",
          permissions: permissionText(command),
          premium: /premium/i.test(`${subcommand.name} ${subcommand.description}`)
        });
        if (args) lines[lines.length - 1].name += ` ${args}`;
      }
    }
    for (const subcommand of subcommands) {
      const args = (subcommand.options ?? []).map(optionSyntax).join(" ");
      lines.push({
        name: `/${command.name} ${subcommand.name}${args ? ` ${args}` : ""}`,
        description: subcommand.description || command.description || "Sin descripción.",
        permissions: permissionText(command),
        premium: /premium/i.test(`${subcommand.name} ${subcommand.description}`)
      });
    }
    return lines;
  }

  const args = options.map(optionSyntax).join(" ");
  lines.push({
    name: `/${command.name}${args ? ` ${args}` : ""}`,
    description: command.description || "Sin descripción.",
    permissions: permissionText(command),
    premium: /premium/i.test(`${command.name} ${command.description}`)
  });
  return lines;
}

function buildModuleEmbed(module, pageLines, pageIndex, pageCount) {
  const description = pageLines.join("\n").slice(0, MAX_EMBED_DESCRIPTION);
  return new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle(`NEXUS BOT · Ayuda · ${module.name}`)
    .setDescription(description || "Este módulo todavía no tiene comandos slash publicados.")
    .setFooter({ text: pageCount > 1 ? `Página ${pageIndex + 1}/${pageCount} · Los comandos se sincronizan con Discord` : "Los comandos se sincronizan con Discord" });
}

export async function handleHelpInteraction(interaction, modules = []) {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName !== "help") return;
    const focused = normalize(interaction.options.getFocused());
    const matches = modules
      .filter(module => normalize(module.name).includes(focused))
      .slice(0, 25)
      .map(module => ({ name: module.name.slice(0, 100), value: module.name.slice(0, 100) }));
    await interaction.respond(matches);
    return;
  }

  if (!interaction.isChatInputCommand() || interaction.commandName !== "help") return;

  // Acknowledge immediately: building the module catalogue can exceed Discord's 3-second deadline.
  await interaction.deferReply({ ephemeral: true });

  const selectedName = interaction.options.getString("modulo");
  if (!selectedName) {
    const moduleList = modules.map(module => {
      const count = (module.commands ?? []).reduce((total, command) => total + commandLines(command).length, 0);
      return `• **${module.name}** — ${count ? `${count} comando(s)` : "sin comandos slash"}`;
    });
    const embed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle("NEXUS BOT · Centro de ayuda")
      .setDescription([
        "Consulta los comandos disponibles de cada módulo.",
        "",
        "**Cómo usarlo**",
        "`/help` — muestra los módulos.",
        "`/help modulo:` — escribe el nombre y selecciónalo en las sugerencias para ver sus comandos.",
        "",
        "**Módulos**",
        ...moduleList
      ].join("\n").slice(0, MAX_EMBED_DESCRIPTION))
      .setFooter({ text: "La ayuda se genera desde los comandos registrados por NEXUS BOT." });
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  const module = modules.find(item => normalize(item.name) === normalize(selectedName));
  if (!module) {
    await interaction.editReply({ content: "No encuentro ese módulo. Escribe `/help` y selecciónalo en las sugerencias del campo módulo." });
    return;
  }

  const lines = (module.commands ?? []).flatMap(commandLines).map(command => {
    const marker = command.premium ? " · **PREMIUM**" : "";
    const permissions = command.permissions ? `\nPermisos: ${command.permissions}` : "";
    return `**${command.name}**${marker}\n${command.description}${permissions}`;
  });
  if (!lines.length) {
    const embed = buildModuleEmbed(module, [], 0, 1);
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  const pages = [];
  let current = [];
  let length = 0;
  for (const line of lines) {
    const lineLength = line.length + 2;
    if (length + lineLength > MAX_EMBED_DESCRIPTION && current.length) {
      pages.push(current);
      current = [];
      length = 0;
    }
    current.push(line);
    length += lineLength;
  }
  if (current.length) pages.push(current);
  const embeds = pages.slice(0, 10).map((page, index) =>
    buildModuleEmbed(module, page, index, Math.min(pages.length, 10))
  );
  await interaction.editReply({ embeds: [embeds[0]] });
  for (const embed of embeds.slice(1)) {
    await interaction.followUp({ embeds: [embed], ephemeral: true });
  }
}

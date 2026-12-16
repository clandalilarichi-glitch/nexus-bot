import { getCommunityRolePanel } from "../database/community-role-panels.js";

function isManageableRole(member, role) {
  return Boolean(role && role.editable && !role.managed && role.id !== member.guild.id);
}

async function replyEphemeral(interaction, content) {
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ content, ephemeral: true });
  } else {
    await interaction.reply({ content, ephemeral: true });
  }
}

async function toggleRole(interaction, roleId, panel) {
  const role = await interaction.guild.roles.fetch(roleId);
  const member = await interaction.guild.members.fetch(interaction.user.id);
  if (!isManageableRole(member, role)) {
    await replyEphemeral(interaction, "Ese rol no existe o NEXUS BOT no tiene permiso para gestionarlo.");
    return;
  }

  if (panel.selection_mode === "single") {
    if (member.roles.cache.has(role.id)) {
      await member.roles.remove(role, "Rol autogestionado mediante Comunidad");
      await replyEphemeral(interaction, "Se ha retirado el rol **" + role.name + "**.");
      return;
    }

    const configuredRoleIds = (Array.isArray(panel.role_options) ? panel.role_options : [])
      .map((option) => option.roleId)
      .filter((id) => id !== role.id && member.roles.cache.has(id));

    const otherRoles = await Promise.all(
      configuredRoleIds.map((id) => interaction.guild.roles.fetch(id))
    );
    if (otherRoles.some((otherRole) => !isManageableRole(member, otherRole))) {
      await replyEphemeral(interaction, "No se pudo actualizar tu selección de roles. Comprueba la jerarquía de roles del bot.");
      return;
    }

    if (otherRoles.length) {
      await member.roles.remove(otherRoles, "Selección única de roles de Comunidad");
    }
    await member.roles.add(role, "Selección única de roles de Comunidad");
    await replyEphemeral(interaction, "Se ha actualizado tu rol a **" + role.name + "**.");
    return;
  }

  if (member.roles.cache.has(role.id)) {
    await member.roles.remove(role, "Rol autogestionado mediante Comunidad");
    await replyEphemeral(interaction, "Se ha retirado el rol **" + role.name + "**.");
  } else {
    await member.roles.add(role, "Rol autogestionado mediante Comunidad");
    await replyEphemeral(interaction, "Se te ha asignado el rol **" + role.name + "**.");
  }
}

export async function handleCommunityRoleInteraction(interaction) {
  const isButton = interaction.isButton();
  const isSelect = interaction.isStringSelectMenu();
  if (!isButton && !isSelect) return false;

  const customId = interaction.customId || "";
  const buttonPrefix = "nexus:community:role:";
  const selectId = "nexus:community:roles:select";

  if (!customId.startsWith(buttonPrefix) && customId !== selectId) {
    return false;
  }

  try {
    const panel = await getCommunityRolePanel(interaction.message.id);
    if (!panel || panel.guild_id !== interaction.guildId) {
      await replyEphemeral(interaction, "Este panel de roles ya no está disponible.");
      return true;
    }

    const configuredRoles = Array.isArray(panel.role_options)
      ? panel.role_options
      : [];

    if (isButton) {
      const roleId = customId.slice(buttonPrefix.length);
      if (!configuredRoles.some((option) => option.roleId === roleId)) {
        await replyEphemeral(interaction, "Este rol no pertenece a la configuración del panel.");
        return true;
      }

      await toggleRole(interaction, roleId, panel);
      return true;
    }

    const selected = interaction.values || [];
    const allowedIds = new Set(configuredRoles.map((option) => option.roleId));
    if (
      selected.length === 0 ||
      selected.length > Number(panel.max_values) ||
      selected.some((roleId) => !allowedIds.has(roleId))
    ) {
      await replyEphemeral(interaction, "La selección no es válida para este panel.");
      return true;
    }

    const member = await interaction.guild.members.fetch(interaction.user.id);
    const roles = await Promise.all(selected.map((id) => interaction.guild.roles.fetch(id)));
    if (roles.some((role) => !isManageableRole(member, role))) {
      await replyEphemeral(interaction, "Uno de los roles ya no existe o no se puede gestionar.");
      return true;
    }

    if (panel.selection_mode === "single") {
      const selectedRole = roles[0];
      const currentRoleIds = configuredRoles
        .map((option) => option.roleId)
        .filter((id) => member.roles.cache.has(id));

      if (currentRoleIds.includes(selectedRole.id)) {
        await member.roles.remove(selectedRole, "Selección de rol de Comunidad");
        await replyEphemeral(interaction, "Se ha retirado el rol **" + selectedRole.name + "**.");
      } else {
        const otherCurrentRoles = currentRoleIds.filter((id) => id !== selectedRole.id);
        const toRemove = await Promise.all(otherCurrentRoles.map((id) => interaction.guild.roles.fetch(id)));
        if (toRemove.some((role) => !isManageableRole(member, role))) {
          await replyEphemeral(interaction, "No se pudo actualizar tu selección de roles.");
          return true;
        }
        if (toRemove.length) {
          await member.roles.remove(toRemove, "Selección única de roles de Comunidad");
        }
        await member.roles.add(selectedRole, "Selección única de roles de Comunidad");
        await replyEphemeral(interaction, "Se ha actualizado tu rol a **" + selectedRole.name + "**.");
      }
      return true;
    }

    // En selección múltiple, cada opción elegida actúa como un interruptor:
    // asigna el rol si no lo tiene y lo retira si ya lo tiene. No se eliminan
    // otros roles que el miembro haya elegido en interacciones anteriores.
    const additions = roles.filter((role) => !member.roles.cache.has(role.id));
    const removals = roles.filter((role) => member.roles.cache.has(role.id));

    if (removals.length) {
      await member.roles.remove(removals, "Retirada de roles mediante panel de Comunidad");
    }
    if (additions.length) {
      await member.roles.add(additions, "Asignación múltiple de roles de Comunidad");
    }
    await replyEphemeral(interaction, "Se han actualizado tus roles.");
    return true;
  } catch (error) {
    console.error("[COMUNIDAD] Error procesando un panel de roles:", error);
    await replyEphemeral(interaction, "No se pudieron actualizar tus roles. Comprueba los permisos del bot.");
    return true;
  }
}

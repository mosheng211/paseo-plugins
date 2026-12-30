import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import {
  activeAccount,
  primaryText,
  shortLabel,
  useAccountsQuery,
  useAutoRefresh,
  useQuotaDisplay,
} from "./accounts";
import { accountsSettings, DEFAULT_REFRESH_INTERVAL_MINUTES } from "../shared/settings.js";

export function AccountsSidebarItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const accounts = useAccountsQuery(false);
  const mode = useQuotaDisplay();
  const settings = useSettings(accountsSettings);
  const refreshIntervalMinutes =
    settings.status === "ready"
      ? (settings.values.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES)
      : DEFAULT_REFRESH_INTERVAL_MINUTES;
  useAutoRefresh(refreshIntervalMinutes);
  const current = activeAccount(accounts.data);
  const summary = primaryText(current, mode);
  return (
    <SidebarRow
      icon="ArrowLeftRight"
      label={shortLabel(current)}
      active={currentScreen?.screenId === "accounts"}
      onPress={() => openScreen({ screenId: "accounts" })}
      trailing={
        summary === "" ? undefined : (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
            {summary}
          </Text>
        )
      }
    />
  );
}

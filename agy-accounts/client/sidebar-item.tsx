import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import {
  activeAccount,
  primaryText,
  shortLabel,
  useAccountsQuery,
  useQuotaDisplay,
} from "./accounts";

export function AccountsSidebarItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const accounts = useAccountsQuery(false);
  const mode = useQuotaDisplay();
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

import { typeScale } from "../../shared/theme/cardStyles";
import { StyleSheet } from "react-native";

export const navigationStyles = StyleSheet.create({
  heading: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 52 },
  headingText: { flex: 1, minWidth: 90, gap: 3 },
  title: { fontSize: 22, lineHeight: 30, fontWeight: "600" },
  count: { ...typeScale.detail },
  drawerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 8,
  },
  newDraftBody: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    paddingHorizontal: 16,
  },
  newDraftWelcome: { alignItems: "center", gap: 8, maxWidth: 320 },
  newDraftIcon: {
    width: 54,
    height: 54,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  newDraftIconBadge: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 23,
    height: 23,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
});

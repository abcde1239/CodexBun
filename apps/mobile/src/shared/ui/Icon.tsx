import { Text, View } from "react-native";
import { DetailIcon, isDetailIcon, type DetailIconName } from "./DetailIcon";

const glyphs = {
  directory: "☰",
  close: "×",
};
const chevronAngles = {
  "chevron-back": "225deg",
  "chevron-forward": "45deg",
  "chevron-down": "135deg",
} as const;

export type IconName =
  | DetailIconName
  | keyof typeof chevronAngles
  | keyof typeof glyphs
  | "refresh-outline"
  | "add"
  | "copy"
  | "image-outline"
  | "file-outline"
  | "pencil"
  | "settings-outline"
  | "folder-open-outline"
  | "chatbubble-outline"
  | "display-outline"
  | "bell-outline"
  | "half-circle-outline";
export function Icon({ name, size, color }: { name: IconName; size: number; color: string }) {
  if (isDetailIcon(name)) return <DetailIcon name={name} size={size} color={color} />;
  if (name === "display-outline" || name === "bell-outline" || name === "half-circle-outline") {
    const stroke = Math.max(1, size * 0.075);
    if (name === "display-outline") {
      return (
        <View
          accessible={false}
          style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
        >
          <View
            style={{
              width: size,
              height: size * 0.67,
              borderWidth: stroke,
              borderColor: color,
              borderRadius: size * 0.14,
            }}
          />
          <View style={{ width: stroke, height: size * 0.12, backgroundColor: color }} />
          <View
            style={{
              width: size * 0.5,
              height: stroke,
              backgroundColor: color,
              borderRadius: stroke,
            }}
          />
        </View>
      );
    }
    if (name === "bell-outline") {
      return (
        <View
          accessible={false}
          style={{
            width: size,
            height: size,
            alignItems: "center",
            justifyContent: "center",
            gap: stroke,
          }}
        >
          <View
            style={{
              width: size * 0.73,
              height: size * 0.68,
              borderWidth: stroke,
              borderColor: color,
              borderTopLeftRadius: size * 0.38,
              borderTopRightRadius: size * 0.38,
              borderBottomLeftRadius: size * 0.12,
              borderBottomRightRadius: size * 0.12,
            }}
          />
          <View
            style={{
              width: stroke * 2,
              height: stroke * 2,
              borderRadius: stroke,
              backgroundColor: color,
            }}
          />
        </View>
      );
    }
    return (
      <View
        accessible={false}
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: color,
          overflow: "hidden",
        }}
      >
        <View style={{ width: "50%", height: "100%", backgroundColor: color }} />
      </View>
    );
  }
  if (name === "file-outline") {
    const stroke = Math.max(1, size * 0.08);
    return (
      <View
        accessible={false}
        style={{
          width: size * 0.76,
          height: size,
          borderWidth: stroke,
          borderColor: color,
          borderRadius: size * 0.13,
          alignItems: "center",
          justifyContent: "center",
          gap: stroke * 2,
        }}
      >
        <View style={{ width: size * 0.4, height: stroke, backgroundColor: color }} />
        <View style={{ width: size * 0.4, height: stroke, backgroundColor: color }} />
      </View>
    );
  }
  if (name === "image-outline") {
    const stroke = Math.max(1, size * 0.075);
    return (
      <View
        accessible={false}
        style={{
          width: size,
          height: size * 0.82,
          borderRadius: size * 0.15,
          borderColor: color,
          borderWidth: stroke,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            position: "absolute",
            top: size * 0.13,
            right: size * 0.13,
            width: size * 0.16,
            height: size * 0.16,
            borderRadius: size * 0.08,
            backgroundColor: color,
          }}
        />
        <View
          style={{
            position: "absolute",
            top: size * 0.43,
            left: size * 0.15,
            width: size * 0.53,
            height: size * 0.53,
            borderLeftWidth: stroke,
            borderTopWidth: stroke,
            borderColor: color,
            transform: [{ rotate: "45deg" }],
          }}
        />
      </View>
    );
  }
  if (name === "refresh-outline") {
    const stroke = size * 0.08;
    const arc = size * 0.72;
    return (
      <View
        accessible={false}
        pointerEvents="none"
        style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{
            width: arc,
            height: arc,
            borderRadius: arc / 2,
            borderWidth: stroke,
            borderColor: color,
            borderRightColor: "transparent",
            transform: [{ rotate: "-25deg" }],
          }}
        />
        <View
          style={{
            position: "absolute",
            top: size * 0.17,
            right: size * 0.12,
            width: size * 0.3,
            height: size * 0.3,
            borderRightWidth: stroke,
            borderBottomWidth: stroke,
            borderColor: color,
          }}
        />
      </View>
    );
  }
  if (name === "chevron-back" || name === "chevron-forward" || name === "chevron-down") {
    return (
      <View
        accessible={false}
        pointerEvents="none"
        style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{
            width: size * 0.45,
            height: size * 0.45,
            borderTopWidth: 1.6,
            borderRightWidth: 1.6,
            borderColor: color,
            transform: [{ rotate: chevronAngles[name] }],
          }}
        />
      </View>
    );
  }
  if (name === "add" || name === "close") {
    return (
      <View
        accessible={false}
        style={{
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
          transform: [{ rotate: name === "close" ? "45deg" : "0deg" }],
        }}
      >
        <View style={{ width: size * 0.85, height: 1.7, backgroundColor: color }} />
        <View
          style={{ position: "absolute", height: size * 0.85, width: 1.7, backgroundColor: color }}
        />
      </View>
    );
  }
  if (name === "pencil") {
    const stroke = size * 0.08;
    return (
      <View
        accessible={false}
        pointerEvents="none"
        style={{
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
          transform: [{ rotate: "45deg" }],
        }}
      >
        <View
          style={{
            width: size * 0.34,
            height: size * 0.72,
            borderWidth: stroke,
            borderColor: color,
            borderTopLeftRadius: 2,
            borderTopRightRadius: 2,
          }}
        />
        <View
          style={{
            width: 0,
            height: 0,
            borderLeftWidth: size * 0.17,
            borderRightWidth: size * 0.17,
            borderTopWidth: size * 0.25,
            borderLeftColor: "transparent",
            borderRightColor: "transparent",
            borderTopColor: color,
          }}
        />
      </View>
    );
  }
  if (name === "copy") {
    return (
      <View accessible={false} style={{ width: size, height: size }}>
        <View
          style={{
            position: "absolute",
            left: 2,
            top: 2,
            width: size - 7,
            height: size - 7,
            borderColor: color,
            borderWidth: 1.4,
            borderRadius: 3,
          }}
        />
        <View
          style={{
            position: "absolute",
            right: 1,
            bottom: 1,
            width: size - 7,
            height: size - 7,
            borderColor: color,
            borderWidth: 1.4,
            borderRadius: 3,
            backgroundColor: "transparent",
          }}
        />
      </View>
    );
  }
  if (name === "settings-outline") {
    return (
      <View
        accessible={false}
        style={{ width: size, height: size, justifyContent: "space-evenly" }}
      >
        {[4, 13].map((left) => (
          <View key={left} style={{ height: 6, justifyContent: "center" }}>
            <View style={{ height: 2, borderRadius: 1, backgroundColor: color }} />
            <View
              style={{
                position: "absolute",
                left,
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: color,
              }}
            />
          </View>
        ))}
      </View>
    );
  }
  if (name === "directory") {
    return (
      <View accessible={false} style={{ width: 20, gap: 5 }}>
        <View style={{ width: 19, height: 2, borderRadius: 1, backgroundColor: color }} />
        <View style={{ width: 11, height: 2, borderRadius: 1, backgroundColor: color }} />
      </View>
    );
  }
  if (name === "folder-open-outline" || name === "chatbubble-outline") {
    const folder = name === "folder-open-outline";
    return (
      <View accessible={false} style={{ width: size, height: size, justifyContent: "center" }}>
        <View
          style={{
            width: size,
            height: folder ? 14 : 15,
            borderWidth: 1.5,
            borderColor: color,
            borderRadius: folder ? 3 : 6,
          }}
        />
        <View
          style={{
            position: "absolute",
            left: 3,
            top: folder ? 1 : 16,
            width: folder ? 7 : 4,
            height: 3,
            borderColor: color,
            borderLeftWidth: 1.5,
            borderTopWidth: folder ? 1.5 : 0,
            transform: [{ skewX: folder ? "20deg" : "-24deg" }],
          }}
        />
      </View>
    );
  }
  return (
    <Text
      accessible={false}
      allowFontScaling={false}
      style={{ color, fontSize: size * 1.3, includeFontPadding: false, textAlign: "center" }}
    >
      {glyphs[name]}
    </Text>
  );
}

import "./agent-avatar.css";

const petals = [
  { count: 5, path: "M8 8C.7 8 1.7.2 8 .7Q11 4 8 8Z" },
  { count: 8, path: "M8 8Q3 3 8 .4Q13 3 8 8Z" },
  { count: 6, path: "M8 8Q1.7 7 4.5 2Q8-1 11.5 2Q13 6 8 8Z" },
  { count: 9, path: "M8 .2 10 5 8 8 6 5Z" },
  { count: 7, path: "M8 8C3 7 4 .5 8 .8C11 .5 11 6 8 8Z" },
];

// Use the whole ID so sequential IDs with similar suffixes do not share a mark.
export function AgentAvatar({ id }: { id: string }) {
  let hash = 2166136261;
  for (const character of id.toLowerCase())
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  const key = hash >>> 0;
  const { count, path } = petals[key % petals.length];
  return (
    <svg
      className="child-agent-avatar"
      data-tone={(key >>> 12) % petals.length}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      {Array.from({ length: count }, (_, index) => (
        <path
          key={index}
          d={path}
          transform={`rotate(${(index * 360) / count} 8 8)`}
          opacity={0.7 + (index % 3) * 0.15}
        />
      ))}
      <circle cx="8" cy="8" r="1.65" fill="var(--surface-page)" opacity=".6" />
    </svg>
  );
}

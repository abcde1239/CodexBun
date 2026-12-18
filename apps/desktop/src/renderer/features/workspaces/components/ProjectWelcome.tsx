export function ProjectWelcome({ name }: { name?: string }) {
  return (
    <div className="project-welcome">
      <svg
        aria-hidden="true"
        width="48"
        height="48"
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M11 9h26a5 5 0 0 1 5 5v15a5 5 0 0 1-5 5H18l-7 6v-6a5 5 0 0 1-5-5V14a5 5 0 0 1 5-5Z" />
        <path d="M18 21.5h12m-6-6v12" />
      </svg>
      <h3>
        {name ? (
          <>
            你想让我们在 <bdi>{name}</bdi> 中构建什么？
          </>
        ) : (
          "有什么可以帮忙的？"
        )}
      </h3>
    </div>
  );
}

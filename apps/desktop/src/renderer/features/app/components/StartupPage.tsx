import { useEffect, useState } from "react";

export function StartupPage({ pending, onContinue }: { pending: string; onContinue: () => void }) {
  const [canContinue, setCanContinue] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setCanContinue(true), 5000);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <main className="startup-page" aria-labelledby="startup-title">
      <img src="./app.ico" width={48} height={48} alt="" />
      <h1 id="startup-title">CodexBun</h1>
      <p role="status">
        <span className="startup-spinner" aria-hidden="true" />
        <span className="activity-sweep">
          {pending ? `正在加载${pending}…` : "正在打开工作台…"}
        </span>
      </p>
      <div className="startup-continue">
        {canContinue && (
          <button type="button" onClick={onContinue}>
            先进入工作台
          </button>
        )}
      </div>
    </main>
  );
}

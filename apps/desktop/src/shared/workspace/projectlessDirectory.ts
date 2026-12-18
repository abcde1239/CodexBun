export type ProjectlessDirectory = {
  mode: "default" | "custom";
  path: string;
  revision: string;
};

export type ChooseProjectlessDirectory = Pick<ProjectlessDirectory, "mode" | "revision">;

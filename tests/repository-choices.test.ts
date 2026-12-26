import { describe, expect, it } from "vitest";
import { DEPLOY_TARGETS, deployTarget, deployTargetOptions, repositoryHint, startingProjectId } from "@/components/repositoryChoices";

describe("repository screens", () => {
  it("shows every target it would send", () => {
    for (const requested of ["ionq-forte-1", "aws-sv1", "no-such-machine", undefined]) {
      const target = deployTarget(requested, "auto");
      expect(deployTargetOptions(target).map((option) => option.id)).toContain(target);
    }
    expect(deployTargetOptions("aws-sv1").at(-1)).toEqual({ id: "aws-sv1", label: "Amazon SV1" });
    expect(deployTargetOptions("auto")).toBe(DEPLOY_TARGETS);
  });

  it("ignores a target that names no machine", () => {
    expect(deployTarget("no-such-machine", "ibm-fez")).toBe("ibm-fez");
    expect(deployTarget(undefined, "ibm-marrakesh")).toBe("ibm-marrakesh");
    expect(deployTarget(undefined, "")).toBe("auto");
    expect(deployTarget("aws-sv1", "ibm-fez")).toBe("aws-sv1");
  });

  it("opens the project that was asked for, else the newest", () => {
    const projects = [{ id: "newest" }, { id: "older" }];
    expect(startingProjectId(projects, "older")).toBe("older");
    expect(startingProjectId(projects, "removed")).toBe("newest");
    expect(startingProjectId(projects, null)).toBe("newest");
    expect(startingProjectId([], "older")).toBe("");
  });

  it("does not suggest connecting GitHub where that cannot work", () => {
    const missing = "Repository, ref, or file was not found. Private repositories require a GitHub App connection.";
    expect(repositoryHint(missing, false)).toBe("Repository, ref, or file was not found. Only public repositories can be imported.");
    expect(repositoryHint("Private repositories require a GitHub App connection for your organization.", false))
      .toBe("Only public repositories can be imported.");
    const limited = "GitHub rejected the request or the API rate limit was reached.";
    expect(repositoryHint(limited, false)).toBe(limited);
    expect(repositoryHint(limited, true)).toContain("Connect GitHub");
  });
});

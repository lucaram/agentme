import { describe, expect, it } from "vitest";
import { thinkingSteps } from "@/components/chat/AgentThinking";

describe("what your agent says while it works", () => {
  it("follows what you asked", () => {
    expect(thinkingSteps("I want to order tandoori chicken from @trattoria")).toEqual(["Reading your order…", "Checking @trattoria's menu…", "Putting your order together…"]);
    expect(thinkingSteps("Arrange dinner with @marco on Saturday")).toEqual(["Reading your message…", "Checking with @marco…", "Putting it together…"]);
    expect(thinkingSteps("What's the weather in Camden tomorrow?")).toEqual(["Thinking…", "Looking it up…", "Putting the answer together…"]);
    expect(thinkingSteps("What's a good name for a cat?")).toEqual(["Thinking…", "Working on it…", "Putting it together…"]);
    expect(thinkingSteps("", true)[0]).toBe("Reading your files…");
  });
});

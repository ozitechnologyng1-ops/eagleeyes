import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { AgentPolicyButton } from "../../src/pages/AgentPolicies";

describe("agent policy modals", () => {
  it.each([
    ["terms", "Terms and Conditions", "Location checks for Lagos polling-unit agents"],
    ["privacy", "Privacy Policy", "Location data for Lagos result uploads"],
  ] as const)(
    "opens %s in a named dialog from a button instead of a link",
    (policy, title, content) => {
      const markup = renderToStaticMarkup(<AgentPolicyButton policy={policy} />);
      const headingId = markup.match(/<dialog aria-labelledby="([^"]+)"/)?.[1];

      expect(markup).toContain('type="button" aria-haspopup="dialog"');
      expect(markup).not.toContain("<a ");
      expect(headingId).toBeTruthy();
      expect(markup).toContain(`<h1 id="${headingId}"`);
      expect(markup).toContain(`>${title}</h1>`);
      expect(markup).toContain(content);
      expect(markup).toContain('<form method="dialog">');
      expect(markup).toContain(">Close</button>");
    },
  );
});

/**
 * Comments are internal unless a caller asks for a client-visible one (1.14.0). Run with `npm test`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateCommentSchema, UpdateCommentSchema } from "../dist/schemas/comment.js";

test("create_comment defaults to internal", () => {
  const parsed = CreateCommentSchema.parse({ task_id: "1", body: "PR ready for review" });
  assert.equal(parsed.visible_to_clients, false);
});

test("create_comment is client-visible only when asked", () => {
  const parsed = CreateCommentSchema.parse({ task_id: "1", body: "This is now live.", visible_to_clients: true });
  assert.equal(parsed.visible_to_clients, true);
});

test("update_comment leaves visibility alone unless given", () => {
  const parsed = UpdateCommentSchema.parse({ comment_id: "1", body: "edited" });
  assert.equal(parsed.visible_to_clients, undefined);
});

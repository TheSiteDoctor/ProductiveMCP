/**
 * Response formatting utilities
 */

import { marked, Token, Tokens } from "marked";
import {
  CHARACTER_LIMIT,
  CUSTOM_FIELD_IDS,
  TASK_TYPE_OPTIONS,
  PRIORITY_OPTIONS,
  LABEL_OPTIONS,
} from "../constants.js";
import { optionName } from "./option-labels.js";
import type {
  Board,
  BoardAttributes,
  FormattedBoard,
  FormattedTask,
  FormattedProject,
  FormattedTaskList,
  FormattedPerson,
  FormattedAttachment,
  Attachment,
  AttachmentAttributes,
  BatchOperationSummary,
  ResponseFormat,
  Task,
  TaskAttributes,
  Project,
  ProjectAttributes,
  TaskList,
  TaskListAttributes,
  Person,
  PersonAttributes,
  JSONAPIResponse,
  Budget,
  BudgetAttributes,
  FormattedBudget,
  BudgetAuditResult,
  RevenueDistribution,
  RevenueDistributionAttributes,
  FormattedRevenueDistribution,
  OverdueDistributionReport,
  Service,
  ServiceAttributes,
  FormattedService,
  ServiceType,
  ServiceTypeAttributes,
  FormattedServiceType,
  ProductiveDoc,
  ProductiveDocNode,
  Deal,
  DealAttributes,
  FormattedDeal,
  DealStatus,
  DealStatusAttributes,
  FormattedDealStatus,
  Timer,
  TimerAttributes,
  FormattedTimer,
  TimeEntry,
  TimeEntryAttributes,
  FormattedTimeEntry,
} from "../types.js";

/**
 * Convert Markdown to HTML for Productive.io
 * Productive accepts HTML in description fields, but Claude outputs Markdown.
 * This function automatically converts Markdown to HTML.
 */
export function markdownToHtml(markdown: string): string {
  if (!markdown || markdown.trim() === "") {
    return markdown;
  }

  // Configure marked for safe, clean HTML output
  marked.setOptions({
    gfm: true, // GitHub Flavored Markdown
    breaks: true, // Convert \n to <br>
  });

  // Convert markdown to HTML and remove wrapping <p> tags if it's a single paragraph
  const html = marked.parse(markdown, { async: false }) as string;

  // Clean up: remove trailing newlines and trim
  return html.trim();
}

// Productive Document Format types imported from types.ts

/**
 * Generate a random 10-character alphanumeric node ID matching Productive's format.
 * Required by Productive's real-time collaborative editor to track document state.
 */
function generateNodeId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(
    { length: 10 },
    () => chars[Math.floor(Math.random() * chars.length)],
  ).join("");
}

/**
 * Convert Markdown to Productive JSON Document Format for Pages.
 * Productive Pages use a JSON document format similar to Atlassian Document Format (ADF).
 * This function parses markdown and converts it to the required structure.
 */
export function markdownToProductiveDoc(markdown: string): ProductiveDoc {
  if (!markdown || markdown.trim() === "") {
    // Return empty document structure
    return { type: "doc", content: [] };
  }

  // Parse markdown into tokens using marked's lexer
  const tokens = marked.lexer(markdown);

  // Convert tokens to Productive document nodes
  return {
    type: "doc",
    content: convertTokensToNodes(tokens),
  };
}

/**
 * Convert Markdown to a stringified Productive document JSON.
 * Productive's Pages API expects the body attribute as a stringified JSON string
 * (confirmed by live API testing — sending a raw object causes the API to reject
 * the body and return an empty default document).
 * e.g. "body": "{\"type\":\"doc\",\"content\":[...]}"
 */
export function markdownToProductiveDocString(markdown: string): string {
  return JSON.stringify(markdownToProductiveDoc(markdown));
}

/**
 * Convert marked tokens to Productive document nodes
 */
function convertTokensToNodes(tokens: Token[]): ProductiveDocNode[] {
  const nodes: ProductiveDocNode[] = [];

  for (const token of tokens) {
    const node = convertTokenToNode(token);
    if (node) {
      nodes.push(node);
    }
  }

  return nodes;
}

/**
 * Convert a single marked token to a Productive document node
 */
function convertTokenToNode(token: Token): ProductiveDocNode | null {
  switch (token.type) {
    case "heading":
      return {
        type: "heading",
        attrs: {
          level: Math.min(token.depth, 3), // Productive supports 3 levels
          id: generateNodeId(),
          horizontalAlign: "start",
        },
        content: convertInlineTokens(token.tokens || []),
      };

    case "paragraph":
      return {
        type: "paragraph",
        attrs: { id: generateNodeId(), horizontalAlign: "start" },
        content: convertInlineTokens(token.tokens || []),
      };

    case "blockquote":
      return {
        type: "blockquote",
        attrs: { id: generateNodeId() },
        content: convertTokensToNodes(token.tokens || []),
      };

    case "list":
      return {
        type: token.ordered ? "ol" : "ul",
        attrs: { id: generateNodeId() },
        content: (token.items || []).map((item: Tokens.ListItem) => ({
          type: "li",
          content: convertListItemTokens(item.tokens || []),
        })),
      };

    case "code": {
      // Code blocks become paragraphs with code-marked text.
      // Multi-line content is split into text+br sequences — embedding \n in text
      // nodes violates ProseMirror schema and causes Productive's editor to discard content.
      const lines = token.text.split("\n");
      const codeContent: ProductiveDocNode[] = [];
      lines.forEach((line: string, i: number) => {
        codeContent.push({
          type: "text",
          text: line,
          marks: [{ type: "code" }],
        });
        if (i < lines.length - 1) codeContent.push({ type: "br" });
      });
      return {
        type: "paragraph",
        attrs: { id: generateNodeId(), horizontalAlign: "start" },
        content: codeContent,
      };
    }

    case "table": {
      // Convert GFM tables to Productive's table node format.
      // Structure: table → table_row → table_header (header) / table_cell (body)
      const tableRows: ProductiveDocNode[] = [];
      if (token.header?.length) {
        tableRows.push({
          type: "table_row",
          content: token.header.map(
            (cell: { tokens?: Token[]; text?: string }) => ({
              type: "table_header",
              attrs: { colspan: 1, rowspan: 1, colwidth: null },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: null, horizontalAlign: null },
                  content: convertInlineTokens(cell.tokens || []),
                },
              ],
            }),
          ),
        });
      }
      for (const row of token.rows || []) {
        tableRows.push({
          type: "table_row",
          content: row.map((cell: { tokens?: Token[]; text?: string }) => ({
            type: "table_cell",
            attrs: { colspan: 1, rowspan: 1, colwidth: null },
            content: [
              {
                type: "paragraph",
                attrs: { id: null, horizontalAlign: null },
                content: convertInlineTokens(cell.tokens || []),
              },
            ],
          })),
        });
      }
      return { type: "table", content: tableRows };
    }

    case "hr":
      return {
        type: "divider",
      };

    case "space":
      // Skip whitespace-only tokens
      return null;

    default:
      // For unknown block types, try to convert as paragraph if it has text
      if ("text" in token && typeof token.text === "string") {
        return {
          type: "paragraph",
          attrs: { id: generateNodeId(), horizontalAlign: "start" },
          content: [{ type: "text", text: token.text }],
        };
      }
      return null;
  }
}

/**
 * Convert list item tokens to Productive nodes
 * List items have a special structure where inline formatting is nested inside text tokens
 */
function convertListItemTokens(tokens: Token[]): ProductiveDocNode[] {
  const nodes: ProductiveDocNode[] = [];

  for (const token of tokens) {
    if (
      token.type === "text" &&
      "tokens" in token &&
      Array.isArray(token.tokens)
    ) {
      // This is a text token with nested inline formatting - wrap in paragraph
      // Paragraphs inside li use id: null per Productive's own document format
      nodes.push({
        type: "paragraph",
        attrs: { id: null, horizontalAlign: null },
        content: convertInlineTokens(token.tokens),
      });
    } else if (
      token.type === "paragraph" ||
      token.type === "heading" ||
      token.type === "list"
    ) {
      // Handle block-level tokens normally
      const node = convertTokenToNode(token);
      if (node) {
        nodes.push(node);
      }
    } else {
      // Fallback: wrap as paragraph
      const inlineNodes = convertInlineToken(token);
      if (inlineNodes.length > 0) {
        nodes.push({
          type: "paragraph",
          attrs: { id: null, horizontalAlign: null },
          content: inlineNodes,
        });
      }
    }
  }

  return nodes;
}

/**
 * Convert inline tokens (text, bold, italic, links, etc.) to Productive nodes
 */
function convertInlineTokens(tokens: Token[]): ProductiveDocNode[] {
  const nodes: ProductiveDocNode[] = [];

  for (const token of tokens) {
    const inlineNodes = convertInlineToken(token);
    nodes.push(...inlineNodes);
  }

  return nodes;
}

/**
 * Convert a single inline token to Productive text nodes with marks
 */
function convertInlineToken(token: Token): ProductiveDocNode[] {
  switch (token.type) {
    case "text":
      return [{ type: "text", text: token.text }];

    case "strong":
      // Bold text - recursively process children with strong mark
      return applyMarkToTokens(token.tokens || [], { type: "strong" });

    case "em":
      // Italic text - recursively process children with em mark
      return applyMarkToTokens(token.tokens || [], { type: "em" });

    case "codespan":
      return [
        {
          type: "text",
          text: token.text,
          marks: [{ type: "code" }],
        },
      ];

    case "link":
      // Links apply mark to all child content
      return applyMarkToTokens(token.tokens || [], {
        type: "link",
        attrs: { href: token.href, title: token.title || undefined },
      });

    case "br":
      // Use the Productive `br` inline node — never embed \n in text nodes,
      // as that violates ProseMirror schema and causes the editor to discard content.
      return [{ type: "br" }];

    case "escape":
      return [{ type: "text", text: token.text }];

    default:
      // For unknown inline types, return as plain text if possible
      if ("text" in token && typeof token.text === "string") {
        return [{ type: "text", text: token.text }];
      }
      if ("raw" in token && typeof token.raw === "string") {
        return [{ type: "text", text: token.raw }];
      }
      return [];
  }
}

/**
 * Apply a mark to all text nodes within tokens
 */
function applyMarkToTokens(
  tokens: Token[],
  mark: { type: string; attrs?: Record<string, unknown> },
): ProductiveDocNode[] {
  const nodes: ProductiveDocNode[] = [];

  for (const token of tokens) {
    const innerNodes = convertInlineToken(token);
    for (const node of innerNodes) {
      if (node.type === "text") {
        // Add the mark to existing marks array
        const existingMarks = node.marks || [];
        node.marks = [...existingMarks, mark];
      }
      nodes.push(node);
    }
  }

  return nodes;
}

/**
 * Format an attachment for display
 */
export function formatAttachment(attachment: Attachment): FormattedAttachment {
  const attrs = attachment.attributes as AttachmentAttributes;

  // Format file size
  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  };

  // Check if it's an image based on content type
  const isImage = attrs.content_type?.startsWith("image/") || false;

  // Check if it's inline
  const isInline = attrs.attachment_type === "inline";

  return {
    id: attachment.id,
    name: attrs.name,
    content_type: attrs.content_type,
    size: attrs.size,
    size_formatted: formatBytes(attrs.size),
    url: attrs.url,
    thumb_url: attrs.thumb || null,
    is_image: isImage,
    is_inline: isInline,
    created_at: attrs.created_at,
  };
}

/**
 * Format a task for display
 */
export function formatTask(
  task: Task,
  orgId: string,
  includedData?: unknown[],
): FormattedTask {
  const attributes = task.attributes as TaskAttributes;

  // Extract project info from relationships and included data
  let projectId: string | null = null;
  let projectName: string | null = null;
  let taskListId: string | null = null;
  let taskListName: string | null = null;
  let assigneeId: string | null = null;
  let assigneeName: string | null = null;

  if (
    task.relationships?.project?.data &&
    "id" in task.relationships.project.data
  ) {
    projectId = task.relationships.project.data.id;

    // Try to find project name in included data
    if (includedData) {
      const project = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "projects" &&
          "id" in item &&
          (item as { id: unknown }).id === projectId,
      );
      if (project?.attributes?.name) {
        projectName = project.attributes.name;
      }
    }
  }

  if (
    task.relationships?.task_list?.data &&
    "id" in task.relationships.task_list.data
  ) {
    taskListId = task.relationships.task_list.data.id;

    // Try to find task list name in included data
    if (includedData) {
      const taskList = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "task_lists" &&
          "id" in item &&
          (item as { id: unknown }).id === taskListId,
      );
      if (taskList?.attributes?.name) {
        taskListName = taskList.attributes.name;
      }
    }
  }

  if (
    task.relationships?.assignee?.data &&
    "id" in task.relationships.assignee.data
  ) {
    assigneeId = task.relationships.assignee.data.id;

    // Try to find assignee name in included data
    if (includedData) {
      const assignee = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { first_name?: string; last_name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "people" &&
          "id" in item &&
          (item as { id: unknown }).id === assigneeId,
      );
      if (assignee?.attributes) {
        const firstName = assignee.attributes.first_name || "";
        const lastName = assignee.attributes.last_name || "";
        assigneeName = `${firstName} ${lastName}`.trim() || null;
      }
    }
  }

  // Extract estimate from top-level attribute (not custom field)
  const estimateMinutes =
    typeof attributes.initial_estimate === "number"
      ? attributes.initial_estimate
      : null;

  // Extract custom fields
  const customFields = attributes.custom_fields || {};

  // Extract task type from custom field
  let taskType: string | null = null;
  if (CUSTOM_FIELD_IDS.TASK_TYPE) {
    const taskTypeOptionId = customFields[CUSTOM_FIELD_IDS.TASK_TYPE];
    if (taskTypeOptionId) {
      // Reverse lookup from TASK_TYPE_OPTIONS
      const taskTypeEntry = Object.entries(TASK_TYPE_OPTIONS).find(
        ([, optionId]) => optionId === String(taskTypeOptionId),
      );
      // Options outside the configured set (e.g. added later) render by their Productive name
      taskType = taskTypeEntry
        ? taskTypeEntry[0]
        : (optionName(CUSTOM_FIELD_IDS.TASK_TYPE, String(taskTypeOptionId)) ?? null);
    }
  }

  // Extract priority from custom field
  let priority: string | null = null;
  if (CUSTOM_FIELD_IDS.PRIORITY) {
    const priorityOptionId = customFields[CUSTOM_FIELD_IDS.PRIORITY];
    if (priorityOptionId) {
      // Reverse lookup from PRIORITY_OPTIONS
      const priorityEntry = Object.entries(PRIORITY_OPTIONS).find(
        ([, optionId]) => optionId === String(priorityOptionId),
      );
      priority = priorityEntry
        ? priorityEntry[0]
        : (optionName(CUSTOM_FIELD_IDS.PRIORITY, String(priorityOptionId)) ?? null);
    }
  }

  // Extract the commit reference (free-text custom field, e.g. IT-204)
  let commitReference: string | null = null;
  if (CUSTOM_FIELD_IDS.COMMIT_REFERENCE) {
    const raw = customFields[CUSTOM_FIELD_IDS.COMMIT_REFERENCE];
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) {
      const trimmed = String(raw).trim();
      commitReference = trimmed.length > 0 ? trimmed : null;
    }
  }

  // Extract workflow status from relationship
  let workflowStatus: string | null = null;
  if (
    task.relationships?.workflow_status?.data &&
    "id" in task.relationships.workflow_status.data
  ) {
    const workflowStatusId = task.relationships.workflow_status.data.id;

    // Try to find workflow status name in included data
    if (includedData) {
      const status = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "workflow_statuses" &&
          "id" in item &&
          (item as { id: unknown }).id === workflowStatusId,
      );
      if (status?.attributes?.name) {
        workflowStatus = status.attributes.name;
      }
    }
  }

  // Extract attachments from relationships and included data
  const attachments: FormattedAttachment[] = [];
  if (task.relationships?.attachments?.data && includedData) {
    const attachmentData = Array.isArray(task.relationships.attachments.data)
      ? task.relationships.attachments.data
      : [task.relationships.attachments.data];

    for (const attachmentRef of attachmentData) {
      if ("id" in attachmentRef) {
        const attachmentObj = includedData.find(
          (item): item is Attachment =>
            typeof item === "object" &&
            item !== null &&
            "type" in item &&
            (item as { type: unknown }).type === "attachments" &&
            "id" in item &&
            (item as { id: unknown }).id === attachmentRef.id,
        );

        if (attachmentObj) {
          attachments.push(formatAttachment(attachmentObj));
        }
      }
    }
  }

  return {
    id: task.id,
    number: attributes.number || null,
    title: attributes.title,
    description: attributes.description || null,
    project_id: projectId,
    project_name: projectName,
    task_list_id: taskListId,
    task_list_name: taskListName,
    assignee_id: assigneeId,
    assignee_name: assigneeName,
    estimate_minutes: estimateMinutes,
    task_type: taskType,
    priority: priority,
    commit_reference: commitReference,
    workflow_status: workflowStatus,
    closed: attributes.closed,
    due_date: attributes.due_date || null,
    start_date: attributes.start_date || null,
    labels: (() => {
      if (!CUSTOM_FIELD_IDS.LABELS) return [];
      const labelValue = customFields[CUSTOM_FIELD_IDS.LABELS];
      if (!labelValue) return [];
      const labelIds = Array.isArray(labelValue)
        ? labelValue.map(String)
        : [String(labelValue)];
      // Option ID → label name: names fetched from the API (refreshed on a
      // miss by primeTaskOptionNames), then productive.config.json
      const reverseLookup = Object.entries(LABEL_OPTIONS).reduce(
        (acc, [name, id]) => {
          acc[id] = name;
          return acc;
        },
        {} as Record<string, string>,
      );
      return labelIds
        .map(
          (id) =>
            optionName(CUSTOM_FIELD_IDS.LABELS, id) ??
            reverseLookup[id] ??
            `Unknown (${id})`,
        )
        .filter(Boolean);
    })(),
    parent_task_id:
      task.relationships?.parent_task?.data &&
      "id" in task.relationships.parent_task.data
        ? task.relationships.parent_task.data.id
        : null,
    is_milestone: attributes.type_id === 3,
    created_at: attributes.created_at,
    url: task.id ? `https://app.productive.io/${orgId}/tasks/${task.id}` : null,
    attachments: attachments,
  };
}

/**
 * Format task as markdown
 */
export function formatTaskMarkdown(task: FormattedTask): string {
  const lines = [
    task.is_milestone ? "# Milestone Details" : "# Task Details",
    "",
    ...(task.warnings ?? []).flatMap((w) => [`> **Warning**: ${w}`, ""]),
    `**ID**: ${task.number ? `#${task.number}` : task.id}`,
    ...(task.commit_reference ? [`**Ref**: ${task.commit_reference}`] : []),
    `**Title**: ${task.title}`,
  ];

  if (task.description) {
    lines.push(`**Description**: ${task.description}`);
  }

  if (task.project_name) {
    lines.push(`**Project**: ${task.project_name}`);
  } else if (task.project_id) {
    lines.push(`**Project ID**: ${task.project_id}`);
  }

  if (task.task_list_name) {
    lines.push(`**Task List**: ${task.task_list_name}`);
  } else if (task.task_list_id) {
    lines.push(`**Task List ID**: ${task.task_list_id}`);
  }

  if (task.assignee_name) {
    lines.push(`**Assignee**: ${task.assignee_name}`);
  } else if (task.assignee_id) {
    lines.push(`**Assignee ID**: ${task.assignee_id}`);
  }

  if (task.task_type) {
    lines.push(`**Type**: ${task.task_type}`);
  }

  if (task.priority) {
    lines.push(`**Priority**: ${task.priority}`);
  }

  for (const field of task.other_custom_fields ?? []) {
    lines.push(`**${field.name}**: ${field.value}`);
  }

  if (task.workflow_status) {
    lines.push(`**Status**: ${task.workflow_status}`);
  }

  if (task.estimate_minutes !== null) {
    const hours = Math.floor(task.estimate_minutes / 60);
    const minutes = task.estimate_minutes % 60;
    const estimateStr =
      hours > 0
        ? minutes > 0
          ? `${hours}h ${minutes}m`
          : `${hours}h`
        : `${minutes}m`;
    lines.push(
      `**Estimate**: ${estimateStr} (${task.estimate_minutes} minutes)`,
    );
  }

  lines.push(`**Status**: ${task.closed ? "Closed" : "Open"}`);

  if (task.due_date) {
    lines.push(`**Due Date**: ${task.due_date}`);
  }

  if (task.start_date) {
    lines.push(`**Start Date**: ${task.start_date}`);
  }

  if (task.labels && task.labels.length > 0) {
    lines.push(`**Labels**: ${task.labels.join(", ")}`);
  }

  if (task.parent_task_id) {
    lines.push(`**Parent Task ID**: ${task.parent_task_id}`);
  }

  const createdDate = new Date(task.created_at).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
  lines.push(`**Created**: ${createdDate}`);

  // Display attachments if present
  if (task.attachments && task.attachments.length > 0) {
    lines.push("", "## Attachments");

    // Group attachments by type
    const inlineAttachments = task.attachments.filter((a) => a.is_inline);
    const regularAttachments = task.attachments.filter((a) => !a.is_inline);

    if (inlineAttachments.length > 0) {
      lines.push("", "**Inline Images:**");
      for (const att of inlineAttachments) {
        const imageIcon = att.is_image ? "🖼️ " : "📎 ";
        lines.push(
          `- ${imageIcon}[${att.name}](${att.url}) (${att.size_formatted})`,
        );
      }
    }

    if (regularAttachments.length > 0) {
      lines.push("", "**Files:**");
      for (const att of regularAttachments) {
        const fileIcon = att.is_image ? "🖼️ " : "📎 ";
        lines.push(
          `- ${fileIcon}[${att.name}](${att.url}) (${att.size_formatted})`,
        );
      }
    }
  }

  if (task.url) {
    lines.push("", `[View in Productive](${task.url})`);
  }

  return lines.join("\n");
}

/**
 * Format a list of tasks as markdown
 */
export function formatTaskListMarkdown(
  tasks: FormattedTask[],
  total?: number,
): string {
  if (tasks.length === 0) {
    return "No tasks found.";
  }

  const lines = ["# Tasks", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} tasks`, "");
  }

  for (const task of tasks) {
    const status = task.closed ? "✓" : "○";
    const taskNum = task.number ? `#${task.number}` : task.id;
    lines.push(`${status} **${taskNum}**: ${task.title}`);

    if (task.project_name) {
      lines.push(`  Project: ${task.project_name}`);
    }

    if (task.due_date) {
      lines.push(`  Due: ${task.due_date}`);
    }

    if (task.url) {
      lines.push(`  [View](${task.url})`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format project for display
 */
export function formatProject(
  project: Project,
  includedData?: unknown[],
): FormattedProject {
  const attributes = project.attributes as ProjectAttributes;

  // Extract client/company info from relationships and included data
  let clientId: string | null = null;
  let clientName: string | null = null;

  if (
    project.relationships?.company?.data &&
    "id" in project.relationships.company.data
  ) {
    clientId = project.relationships.company.data.id;

    // Try to find company name in included data
    if (includedData) {
      const company = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "companies" &&
          "id" in item &&
          (item as { id: unknown }).id === clientId,
      );
      if (company?.attributes?.name) {
        clientName = company.attributes.name;
      }
    }
  }

  return {
    id: project.id,
    name: attributes.name,
    project_number: attributes.project_number || null,
    archived: attributes.archived,
    client_id: clientId,
    client_name: clientName,
  };
}

/**
 * Format projects as markdown
 */
export function formatProjectListMarkdown(
  projects: FormattedProject[],
): string {
  if (projects.length === 0) {
    return "No projects found.";
  }

  const lines = ["# Projects", ""];

  for (const project of projects) {
    const status = project.archived ? "[Archived]" : "[Active]";
    const projectNum = project.project_number
      ? `(${project.project_number})`
      : "";
    lines.push(`- **${project.name}** ${projectNum} ${status}`);
    lines.push(`  ID: ${project.id}`);
    if (project.client_name) {
      lines.push(`  Client: ${project.client_name} (ID: ${project.client_id})`);
    } else if (project.client_id) {
      lines.push(`  Client ID: ${project.client_id}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format task list for display
 */
export function formatTaskList(taskList: TaskList): FormattedTaskList {
  const attributes = taskList.attributes as TaskListAttributes;

  // Extract relationship IDs
  const boardData = taskList.relationships?.board?.data as {
    id: string;
  } | null;
  const projectData = taskList.relationships?.project?.data as {
    id: string;
  } | null;

  return {
    id: taskList.id,
    name: attributes.name || "",
    position: attributes.position ?? null,
    sort_order: null, // Set by caller based on API return order
    archived: attributes.archived_at !== null,
    board_id: boardData?.id ?? null,
    project_id: projectData?.id ?? null,
  };
}

/**
 * Format task lists as markdown
 */
export function formatTaskListsMarkdown(
  taskLists: FormattedTaskList[],
): string {
  if (taskLists.length === 0) {
    return "No task lists found for this project.";
  }

  const lines = ["# Task Lists", ""];

  for (const list of taskLists) {
    const status = list.archived ? "(Inactive)" : "(Active)";
    lines.push(`- **${list.name}** ${status}`);
    lines.push(`  ID: ${list.id}`);
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format a single task list as markdown
 */
export function formatSingleTaskListMarkdown(
  taskList: FormattedTaskList,
): string {
  const status = taskList.archived ? "Archived" : "Active";
  const lines = [
    `# Task List: ${taskList.name}`,
    "",
    `**ID**: ${taskList.id}`,
    `**Status**: ${status}`,
  ];

  if (taskList.position !== null) {
    lines.push(`**Position**: ${taskList.position}`);
  }

  if (taskList.board_id) {
    lines.push(`**Board ID**: ${taskList.board_id}`);
  }

  if (taskList.project_id) {
    lines.push(`**Project ID**: ${taskList.project_id}`);
  }

  return lines.join("\n");
}

/**
 * Format board for display
 */
export function formatBoard(board: Board): FormattedBoard {
  const attributes = board.attributes as BoardAttributes;

  return {
    id: board.id,
    name: attributes.name || "",
    position: attributes.position ?? null,
    archived: attributes.archived_at !== null,
  };
}

/**
 * Format boards as markdown
 */
export function formatBoardsMarkdown(boards: FormattedBoard[]): string {
  if (boards.length === 0) {
    return "No boards found for this project.";
  }

  const lines = ["# Boards", ""];

  for (const board of boards) {
    const status = board.archived ? "(Archived)" : "(Active)";
    lines.push(`- **${board.name}** ${status}`);
    lines.push(`  ID: ${board.id}`);
    if (board.position !== null) {
      lines.push(`  Position: ${board.position}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
/**
 * Format person for display
 */
export function formatPerson(person: Person): FormattedPerson {
  const attributes = person.attributes as PersonAttributes;

  // Handle null/undefined last names
  const firstName = attributes.first_name || "";
  const lastName = attributes.last_name || "";
  const fullName = `${firstName} ${lastName}`.trim() || "Unknown";

  return {
    id: person.id,
    name: fullName,
    email: attributes.email || "No email",
    active: attributes.active !== undefined ? attributes.active : true,
  };
}

/**
 * Format people as markdown
 */
export function formatPeopleListMarkdown(people: FormattedPerson[]): string {
  if (people.length === 0) {
    return "No people found.";
  }

  const lines = ["# People", ""];

  for (const person of people) {
    const status = person.active ? "[Active]" : "[Inactive]";
    lines.push(`- **${person.name}** ${status}`);
    lines.push(`  Email: ${person.email}`);
    lines.push(`  ID: ${person.id}`);
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format batch operation summary as markdown
 */
export function formatBatchSummaryMarkdown(
  summary: BatchOperationSummary,
): string {
  const refs = summary.commit_references;
  const refProblems =
    !!refs && (refs.duplicates.length > 0 || refs.missing_task_ids.length > 0);
  const lines = [
    refProblems
      ? "# Batch Task Creation Results: commit reference problems"
      : "# Batch Task Creation Results",
    "",
    `**Total**: ${summary.total}`,
    `**Successful**: ${summary.successful}`,
    `**Failed**: ${summary.failed}`,
    "",
  ];

  if (refs && refs.duplicates.length > 0) {
    lines.push(
      "## ⚠ Duplicate commit references",
      "",
      "The project's automation gave these references to more than one task. Fix them before anyone branches or commits against them.",
      "",
    );
    for (const dup of refs.duplicates) {
      lines.push(`- **${dup.commit_reference}**: tasks ${dup.task_ids.join(", ")}`);
    }
    lines.push("");
  }
  if (refs && refs.missing_task_ids.length > 0) {
    lines.push(
      "## ⚠ Tasks without a commit reference",
      "",
      `No reference appeared within 10 seconds on: ${refs.missing_task_ids.join(", ")}`,
      "",
    );
  }

  if (summary.successful > 0) {
    lines.push("## Successfully Created Tasks", "");

    for (const result of summary.results) {
      if (result.success && result.task) {
        const taskNum = result.task.number
          ? `#${result.task.number}`
          : result.task.id;
        const ref = result.task.commit_reference;
        lines.push(
          `✓ **${taskNum}**: ${result.task.title}${ref && !result.task.title.includes(ref) ? ` (${ref})` : ""}`,
        );
        if (result.task.url) {
          lines.push(`  [View](${result.task.url})`);
        }
        for (const warning of result.warnings ?? []) {
          lines.push(`  Warning: ${warning}`);
        }
        lines.push("");
      }
    }
  }

  if (summary.failed > 0) {
    lines.push("## Failed Tasks", "");

    for (const result of summary.results) {
      if (!result.success) {
        lines.push(`✗ **${result.title}**`);
        lines.push(`  Error: ${result.error}`);
        lines.push("");
      }
    }
  }

  return lines.join("\n");
}

/**
 * Truncate response if it exceeds character limit
 */
export function truncateResponse(
  content: string,
  format: ResponseFormat,
): string {
  if (content.length <= CHARACTER_LIMIT) {
    return content;
  }

  // Never truncate JSON — mid-string cuts produce invalid JSON that breaks parsers
  if (format === "json") {
    return content;
  }

  const truncated = content.substring(0, CHARACTER_LIMIT);
  return (
    truncated +
    "\n\n---\n**Response truncated.** Use `limit` and `offset` parameters to paginate through results."
  );
}

/**
 * Format response based on format preference
 */
export function formatResponse(
  data: unknown,
  format: ResponseFormat,
  markdownFormatter?: () => string,
): string {
  if (format === "json") {
    return JSON.stringify(data, null, 2);
  }

  if (markdownFormatter) {
    return markdownFormatter();
  }

  // Fallback to JSON if no markdown formatter provided
  return JSON.stringify(data, null, 2);
}

/**
 * Format a budget for display
 */
export function formatBudget(
  budget: Budget,
  orgId: string,
  includedData?: unknown[],
): FormattedBudget {
  const attributes = budget.attributes as BudgetAttributes;

  // Extract relationship data
  let projectId: string | null = null;
  let projectName: string | null = null;
  let companyId: string | null = null;
  let companyName: string | null = null;
  let responsibleId: string | null = null;
  let responsibleName: string | null = null;

  if (
    budget.relationships?.project?.data &&
    "id" in budget.relationships.project.data
  ) {
    projectId = budget.relationships.project.data.id;

    if (includedData) {
      const project = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "projects" &&
          "id" in item &&
          (item as { id: unknown }).id === projectId,
      );
      if (project?.attributes?.name) {
        projectName = project.attributes.name;
      }
    }
  }

  if (
    budget.relationships?.company?.data &&
    "id" in budget.relationships.company.data
  ) {
    companyId = budget.relationships.company.data.id;

    if (includedData) {
      const company = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "companies" &&
          "id" in item &&
          (item as { id: unknown }).id === companyId,
      );
      if (company?.attributes?.name) {
        companyName = company.attributes.name;
      }
    }
  }

  if (
    budget.relationships?.responsible?.data &&
    "id" in budget.relationships.responsible.data
  ) {
    responsibleId = budget.relationships.responsible.data.id;

    if (includedData) {
      const person = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { first_name?: string; last_name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "people" &&
          "id" in item &&
          (item as { id: unknown }).id === responsibleId,
      );
      if (person?.attributes) {
        const firstName = person.attributes.first_name || "";
        const lastName = person.attributes.last_name || "";
        responsibleName = `${firstName} ${lastName}`.trim() || null;
      }
    }
  }

  return {
    id: budget.id,
    name: attributes.name,
    status: attributes.budget_status === 1 ? "open" : "closed",
    start_date: attributes.date || null,
    end_date: attributes.end_date || null,
    delivered_on: attributes.delivered_on || null,
    total: attributes.total || null,
    currency: attributes.currency || null,
    project_id: projectId,
    project_name: projectName,
    company_id: companyId,
    company_name: companyName,
    responsible_id: responsibleId,
    responsible_name: responsibleName,
    created_at: attributes.created_at,
    url: budget.id
      ? `https://app.productive.io/${orgId}/deals/${budget.id}`
      : null,
  };
}

/**
 * Format budgets as markdown list
 */
export function formatBudgetListMarkdown(
  budgets: FormattedBudget[],
  total?: number,
): string {
  if (budgets.length === 0) {
    return "No budgets found.";
  }

  const lines = ["# Budgets", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} budgets`, "");
  }

  for (const budget of budgets) {
    const statusIcon = budget.status === "open" ? "Open" : "Closed";
    const deliveredBadge = budget.delivered_on ? " [Delivered]" : "";
    lines.push(`- **${budget.name}** (${statusIcon})${deliveredBadge}`);
    lines.push(`  ID: ${budget.id}`);

    if (budget.project_name) {
      lines.push(`  Project: ${budget.project_name}`);
    }

    if (budget.total && budget.currency) {
      lines.push(`  Total: ${budget.currency} ${budget.total}`);
    }

    if (budget.end_date) {
      lines.push(`  End Date: ${budget.end_date}`);
    }

    if (budget.delivered_on) {
      lines.push(`  Delivered: ${budget.delivered_on}`);
    }

    if (budget.url) {
      lines.push(`  [View](${budget.url})`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format a single budget as markdown
 */
export function formatSingleBudgetMarkdown(budget: FormattedBudget): string {
  const lines = [`# Budget: ${budget.name}`, ""];

  lines.push(`**ID**: ${budget.id}`);
  lines.push(`**Status**: ${budget.status === "open" ? "Open" : "Closed"}`);

  if (budget.total && budget.currency) {
    lines.push(`**Total**: ${budget.currency} ${budget.total}`);
  }

  if (budget.start_date) {
    lines.push(`**Start Date**: ${budget.start_date}`);
  }

  if (budget.end_date) {
    lines.push(`**End Date**: ${budget.end_date}`);
  }

  if (budget.delivered_on) {
    lines.push(`**Delivered On**: ${budget.delivered_on}`);
  }

  if (budget.project_name) {
    lines.push(
      `**Project**: ${budget.project_name} (ID: ${budget.project_id})`,
    );
  } else if (budget.project_id) {
    lines.push(`**Project ID**: ${budget.project_id}`);
  }

  if (budget.company_name) {
    lines.push(
      `**Company**: ${budget.company_name} (ID: ${budget.company_id})`,
    );
  } else if (budget.company_id) {
    lines.push(`**Company ID**: ${budget.company_id}`);
  }

  if (budget.responsible_name) {
    lines.push(
      `**Responsible**: ${budget.responsible_name} (ID: ${budget.responsible_id})`,
    );
  } else if (budget.responsible_id) {
    lines.push(`**Responsible ID**: ${budget.responsible_id}`);
  }

  const createdDate = new Date(budget.created_at).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
  lines.push(`**Created**: ${createdDate}`);

  if (budget.url) {
    lines.push("", `[View in Productive](${budget.url})`);
  }

  return lines.join("\n");
}

/**
 * Format budget audit results as markdown
 */
export function formatBudgetAuditMarkdown(result: BudgetAuditResult): string {
  const lines = ["# Budget Audit Report", ""];

  lines.push(`**Budgets Checked**: ${result.total_budgets_checked}`);
  lines.push(`**Issues Found**: ${result.issues_found}`);
  lines.push("");

  if (result.issues.length > 0) {
    lines.push("## Issues", "");

    for (const issue of result.issues) {
      const issueIcon =
        issue.issue_type === "expired_end_date"
          ? "Warning: Expired"
          : issue.issue_type === "no_end_date"
            ? "Warning: No End Date"
            : "Info";
      lines.push(`### ${issueIcon}: ${issue.budget_name}`);
      lines.push(`- **Budget ID**: ${issue.budget_id}`);
      if (issue.project_name) {
        lines.push(`- **Project**: ${issue.project_name}`);
      }
      lines.push(`- **Issue**: ${issue.details}`);
      lines.push("");
    }
  }

  if (result.projects_without_open_budget.length > 0) {
    lines.push("## Projects Without Open Budgets", "");

    for (const project of result.projects_without_open_budget) {
      lines.push(`- **${project.project_name}** (ID: ${project.project_id})`);
    }
    lines.push("");
  }

  if (result.issues_found === 0) {
    lines.push("All budgets are healthy with valid end dates.");
  }

  return lines.join("\n");
}

// ============================================================
// Deal formatting
// ============================================================

const STAGE_STATUS_MAP: Record<number, "open" | "won" | "lost"> = {
  1: "open",
  2: "won",
  3: "lost",
};

/**
 * Resolve a named relationship from JSON:API included data
 */
function resolveIncludedName(
  includedData: unknown[] | undefined,
  type: string,
  id: string | null,
  nameExtractor?: (attrs: Record<string, unknown>) => string | null,
): string | null {
  if (!id || !includedData) return null;
  const item = includedData.find(
    (
      i,
    ): i is {
      type: string;
      id: string;
      attributes?: Record<string, unknown>;
    } =>
      typeof i === "object" &&
      i !== null &&
      "type" in i &&
      (i as { type: unknown }).type === type &&
      "id" in i &&
      (i as { id: unknown }).id === id,
  );
  if (!item?.attributes) return null;
  if (nameExtractor) return nameExtractor(item.attributes);
  return (item.attributes.name as string) || null;
}

/**
 * Format a deal for display
 */
export function formatDeal(
  deal: Deal,
  orgId: string,
  includedData?: unknown[],
  revenueDistributions?: FormattedRevenueDistribution[],
): FormattedDeal {
  const attributes = deal.attributes as DealAttributes;

  // Extract relationship IDs
  const projectId =
    deal.relationships?.project?.data && "id" in deal.relationships.project.data
      ? deal.relationships.project.data.id
      : null;
  const companyId =
    deal.relationships?.company?.data && "id" in deal.relationships.company.data
      ? deal.relationships.company.data.id
      : null;
  const responsibleId =
    deal.relationships?.responsible?.data &&
    "id" in deal.relationships.responsible.data
      ? deal.relationships.responsible.data.id
      : null;
  const dealStatusId =
    deal.relationships?.deal_status?.data &&
    "id" in deal.relationships.deal_status.data
      ? deal.relationships.deal_status.data.id
      : null;
  const pipelineId =
    deal.relationships?.pipeline?.data &&
    "id" in deal.relationships.pipeline.data
      ? deal.relationships.pipeline.data.id
      : null;
  const contactId =
    deal.relationships?.contact?.data && "id" in deal.relationships.contact.data
      ? deal.relationships.contact.data.id
      : null;

  // Resolve stage_status from the deal_status relationship's status_id
  let stageStatus: "open" | "won" | "lost" | null = null;
  if (dealStatusId && includedData) {
    const dsItem = includedData.find(
      (
        i,
      ): i is {
        type: string;
        id: string;
        attributes?: Record<string, unknown>;
      } =>
        typeof i === "object" &&
        i !== null &&
        "type" in i &&
        (i as { type: unknown }).type === "deal_statuses" &&
        "id" in i &&
        (i as { id: unknown }).id === dealStatusId,
    );
    if (dsItem?.attributes?.status_id) {
      stageStatus =
        STAGE_STATUS_MAP[dsItem.attributes.status_id as number] || null;
    }
  }

  // Resolve names from included data
  const personNameExtractor = (attrs: Record<string, unknown>) => {
    const first = (attrs.first_name as string) || "";
    const last = (attrs.last_name as string) || "";
    return `${first} ${last}`.trim() || null;
  };

  return {
    id: deal.id,
    name: attributes.name,
    stage_status: stageStatus,
    probability: attributes.probability,
    revenue: attributes.revenue,
    services_revenue: attributes.services_revenue,
    budget_total: attributes.budget_total,
    deal_value: attributes.deal_value ?? null,
    deal_value_source: attributes.deal_value_source ?? null,
    deal_value_total: attributes.deal_value_total ?? null,
    profit: attributes.profit,
    profit_margin: attributes.profit_margin,
    currency: attributes.currency,
    start_date: attributes.date || null,
    end_date: attributes.end_date || null,
    sales_closed_on: attributes.sales_closed_on || null,
    note: attributes.note || null,
    tag_list: attributes.tag_list || [],
    lost_comment: attributes.lost_comment || null,
    days_since_created: attributes.days_since_created,
    days_since_last_activity: attributes.days_since_last_activity,
    days_in_current_stage: attributes.days_in_current_stage,
    last_activity_at: attributes.last_activity_at || null,
    project_id: projectId,
    project_name: resolveIncludedName(includedData, "projects", projectId),
    company_id: companyId,
    company_name: resolveIncludedName(includedData, "companies", companyId),
    responsible_id: responsibleId,
    responsible_name: resolveIncludedName(
      includedData,
      "people",
      responsibleId,
      personNameExtractor,
    ),
    deal_status_id: dealStatusId,
    deal_status_name: resolveIncludedName(
      includedData,
      "deal_statuses",
      dealStatusId,
    ),
    pipeline_id: pipelineId,
    pipeline_name: resolveIncludedName(includedData, "pipelines", pipelineId),
    contact_id: contactId,
    contact_name: resolveIncludedName(
      includedData,
      "contacts",
      contactId,
      personNameExtractor,
    ),
    created_at: attributes.created_at,
    url: deal.id ? `https://app.productive.io/${orgId}/deals/${deal.id}` : null,
    revenue_distributions: revenueDistributions,
  };
}

/**
 * Format deals as markdown list
 */
export function formatDealListMarkdown(
  deals: FormattedDeal[],
  total?: number,
): string {
  if (deals.length === 0) {
    return "No deals found.";
  }

  const lines = ["# Deals", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} deals`, "");
  }

  for (const deal of deals) {
    const stageLabel = deal.stage_status
      ? deal.stage_status.charAt(0).toUpperCase() + deal.stage_status.slice(1)
      : "Unknown";
    lines.push(`- **${deal.name}** (${stageLabel})`);
    lines.push(`  ID: ${deal.id}`);

    if (deal.company_name) {
      lines.push(`  Company: ${deal.company_name}`);
    }
    if (deal.deal_status_name) {
      lines.push(`  Stage: ${deal.deal_status_name}`);
    }
    if (deal.probability !== null && deal.probability !== undefined) {
      lines.push(`  Probability: ${deal.probability}%`);
    }
    if (deal.revenue !== null && deal.revenue !== undefined && deal.currency) {
      lines.push(`  Revenue: ${deal.revenue} ${deal.currency}`);
    }
    if (
      deal.deal_value_total !== null &&
      deal.deal_value_total !== undefined &&
      deal.currency
    ) {
      const sourceLabel =
        deal.deal_value_source === "manual" ? " (manual)" : "";
      lines.push(
        `  Deal value: ${deal.deal_value_total} ${deal.currency}${sourceLabel}`,
      );
    }
    if (deal.responsible_name) {
      lines.push(`  Owner: ${deal.responsible_name}`);
    }
    if (
      deal.days_in_current_stage !== null &&
      deal.days_in_current_stage !== undefined
    ) {
      lines.push(`  Days in stage: ${deal.days_in_current_stage}`);
    }
    if (deal.url) {
      lines.push(`  [View in Productive](${deal.url})`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format a single deal as detailed markdown
 */
export function formatSingleDealMarkdown(deal: FormattedDeal): string {
  const lines = [`# ${deal.name}`, ""];

  const stageLabel = deal.stage_status
    ? deal.stage_status.charAt(0).toUpperCase() + deal.stage_status.slice(1)
    : "Unknown";
  lines.push(`**Status**: ${stageLabel}`);
  lines.push(`**ID**: ${deal.id}`);

  if (deal.pipeline_name) {
    lines.push(`**Pipeline**: ${deal.pipeline_name}`);
  }
  if (deal.deal_status_name) {
    lines.push(`**Stage**: ${deal.deal_status_name}`);
  }
  if (deal.probability !== null && deal.probability !== undefined) {
    lines.push(`**Probability**: ${deal.probability}%`);
  }
  if (deal.revenue !== null && deal.revenue !== undefined && deal.currency) {
    lines.push(`**Revenue**: ${deal.revenue} ${deal.currency}`);
  }
  if (deal.deal_value_total !== null && deal.deal_value_total !== undefined) {
    const sourceLabel = deal.deal_value_source
      ? ` _(source: ${deal.deal_value_source})_`
      : "";
    lines.push(
      `**Deal Value**: ${deal.deal_value_total} ${deal.currency || ""}${sourceLabel}`,
    );
  }
  if (deal.budget_total !== null && deal.budget_total !== undefined) {
    lines.push(`**Budget Total**: ${deal.budget_total} ${deal.currency || ""}`);
  }
  if (deal.profit !== null && deal.profit !== undefined) {
    lines.push(`**Profit**: ${deal.profit} ${deal.currency || ""}`);
  }
  if (deal.profit_margin !== null && deal.profit_margin !== undefined) {
    lines.push(`**Profit Margin**: ${deal.profit_margin}%`);
  }

  lines.push("");
  lines.push("## Relationships");

  if (deal.company_name) {
    lines.push(`**Company**: ${deal.company_name} (ID: ${deal.company_id})`);
  }
  if (deal.responsible_name) {
    lines.push(
      `**Owner**: ${deal.responsible_name} (ID: ${deal.responsible_id})`,
    );
  }
  if (deal.contact_name) {
    lines.push(`**Contact**: ${deal.contact_name} (ID: ${deal.contact_id})`);
  }
  if (deal.project_name) {
    lines.push(`**Project**: ${deal.project_name} (ID: ${deal.project_id})`);
  }

  lines.push("");
  lines.push("## Dates");
  if (deal.start_date) {
    lines.push(`**Date Opened**: ${deal.start_date}`);
  }
  if (deal.end_date) {
    lines.push(`**End Date**: ${deal.end_date}`);
  }
  if (deal.sales_closed_on) {
    lines.push(`**Closed On**: ${deal.sales_closed_on}`);
  }
  lines.push(
    "_Note: Date Opened is when the opportunity was first opened (Productive API attribute `date`). It is NOT a sales-close forecast — see Revenue Distributions for revenue attribution dates._",
  );

  if (deal.revenue_distributions !== undefined) {
    lines.push("");
    lines.push("## Revenue Distributions");
    if (deal.revenue_distributions.length === 0) {
      lines.push("_None attached to this deal._");
    } else {
      for (const dist of deal.revenue_distributions) {
        lines.push(
          `- **${dist.start_on} → ${dist.end_on}** — ${dist.amount_percent}% (ID: ${dist.id})`,
        );
      }
      lines.push(
        "_Revenue distribution periods drive when deal value is recognised as revenue. Manage with productive_create_revenue_distribution / productive_update_revenue_distribution._",
      );
    }
  }

  if (
    deal.days_since_created !== null ||
    deal.days_since_last_activity !== null ||
    deal.days_in_current_stage !== null
  ) {
    lines.push("");
    lines.push("## Activity");
    if (deal.days_since_created !== null) {
      lines.push(`**Days Since Created**: ${deal.days_since_created}`);
    }
    if (deal.days_since_last_activity !== null) {
      lines.push(
        `**Days Since Last Activity**: ${deal.days_since_last_activity}`,
      );
    }
    if (deal.days_in_current_stage !== null) {
      lines.push(`**Days In Current Stage**: ${deal.days_in_current_stage}`);
    }
    if (deal.last_activity_at) {
      lines.push(`**Last Activity**: ${deal.last_activity_at}`);
    }
  }

  if (deal.note) {
    lines.push("", "## Notes", deal.note);
  }

  if (deal.tag_list.length > 0) {
    lines.push("", `**Tags**: ${deal.tag_list.join(", ")}`);
  }

  if (deal.lost_comment) {
    lines.push("", `**Lost Reason**: ${deal.lost_comment}`);
  }

  const createdDate = new Date(deal.created_at).toLocaleDateString("en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
  lines.push("", `**Created**: ${createdDate}`);

  if (deal.url) {
    lines.push("", `[View in Productive](${deal.url})`);
  }

  return lines.join("\n");
}

/**
 * Format a deal status for display
 */
export function formatDealStatus(
  status: DealStatus,
  includedData?: unknown[],
): FormattedDealStatus {
  const attributes = status.attributes as DealStatusAttributes;

  const pipelineId =
    status.relationships?.pipeline?.data &&
    "id" in status.relationships.pipeline.data
      ? status.relationships.pipeline.data.id
      : null;

  return {
    id: status.id,
    name: attributes.name,
    position: attributes.position,
    stage_status: STAGE_STATUS_MAP[attributes.status_id] || "open",
    probability: attributes.probability,
    pipeline_id: pipelineId,
    pipeline_name: resolveIncludedName(includedData, "pipelines", pipelineId),
  };
}

/**
 * Format deal statuses as markdown list
 */
export function formatDealStatusListMarkdown(
  statuses: FormattedDealStatus[],
  total?: number,
): string {
  if (statuses.length === 0) {
    return "No deal statuses found.";
  }

  const lines = ["# Deal Statuses (Pipeline Stages)", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} statuses`, "");
  }

  for (const status of statuses) {
    const stageLabel =
      status.stage_status.charAt(0).toUpperCase() +
      status.stage_status.slice(1);
    lines.push(`- **${status.name}** (${stageLabel})`);
    lines.push(`  ID: ${status.id}`);
    if (status.pipeline_name) {
      lines.push(`  Pipeline: ${status.pipeline_name}`);
    }
    if (status.position !== null) {
      lines.push(`  Position: ${status.position}`);
    }
    if (status.probability !== null) {
      lines.push(`  Auto-probability: ${status.probability}%`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format a revenue distribution for display
 */
export function formatRevenueDistribution(
  distribution: RevenueDistribution,
  includedData?: unknown[],
): FormattedRevenueDistribution {
  const attributes = distribution.attributes as RevenueDistributionAttributes;

  // Extract relationship data
  let dealId: string | null = null;
  let dealName: string | null = null;
  let projectId: string | null = null;
  let projectName: string | null = null;

  if (
    distribution.relationships?.deal?.data &&
    "id" in distribution.relationships.deal.data
  ) {
    dealId = distribution.relationships.deal.data.id;

    if (includedData) {
      const deal = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
          relationships?: {
            project?: { data?: { id?: string } };
          };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "deals" &&
          "id" in item &&
          (item as { id: unknown }).id === dealId,
      );
      if (deal?.attributes?.name) {
        dealName = deal.attributes.name;
      }
      if (deal?.relationships?.project?.data?.id) {
        projectId = deal.relationships.project.data.id;

        // Try to find project name
        const project = includedData.find(
          (
            item,
          ): item is {
            type: string;
            id: string;
            attributes?: { name?: string };
          } =>
            typeof item === "object" &&
            item !== null &&
            "type" in item &&
            (item as { type: unknown }).type === "projects" &&
            "id" in item &&
            (item as { id: unknown }).id === projectId,
        );
        if (project?.attributes?.name) {
          projectName = project.attributes.name;
        }
      }
    }
  }

  return {
    id: distribution.id,
    start_on: attributes.start_on,
    end_on: attributes.end_on,
    amount_percent: attributes.amount_percent,
    deal_id: dealId,
    deal_name: dealName,
    project_id: projectId,
    project_name: projectName,
    created_at: attributes.created_at,
  };
}

/**
 * Format revenue distributions as markdown list
 */
export function formatRevenueDistributionListMarkdown(
  distributions: FormattedRevenueDistribution[],
  total?: number,
): string {
  if (distributions.length === 0) {
    return "No revenue distributions found.";
  }

  const lines = ["# Revenue Distributions", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} distributions`, "");
  }

  for (const dist of distributions) {
    lines.push(
      `- **${dist.start_on} to ${dist.end_on}** (${dist.amount_percent}%)`,
    );
    lines.push(`  ID: ${dist.id}`);

    if (dist.deal_name) {
      lines.push(`  Budget: ${dist.deal_name}`);
    } else if (dist.deal_id) {
      lines.push(`  Budget ID: ${dist.deal_id}`);
    }

    if (dist.project_name) {
      lines.push(`  Project: ${dist.project_name}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format a single revenue distribution as markdown
 */
export function formatSingleRevenueDistributionMarkdown(
  distribution: FormattedRevenueDistribution,
): string {
  const lines = ["# Revenue Distribution", ""];

  lines.push(`**ID**: ${distribution.id}`);
  lines.push(`**Start Date**: ${distribution.start_on}`);
  lines.push(`**End Date**: ${distribution.end_on}`);
  lines.push(`**Amount**: ${distribution.amount_percent}%`);

  if (distribution.deal_name) {
    lines.push(
      `**Budget**: ${distribution.deal_name} (ID: ${distribution.deal_id})`,
    );
  } else if (distribution.deal_id) {
    lines.push(`**Budget ID**: ${distribution.deal_id}`);
  }

  if (distribution.project_name) {
    lines.push(
      `**Project**: ${distribution.project_name} (ID: ${distribution.project_id})`,
    );
  } else if (distribution.project_id) {
    lines.push(`**Project ID**: ${distribution.project_id}`);
  }

  const createdDate = new Date(distribution.created_at).toLocaleString(
    "en-GB",
    {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    },
  );
  lines.push(`**Created**: ${createdDate}`);

  return lines.join("\n");
}

/**
 * Format overdue distributions report as markdown
 */
export function formatOverdueDistributionsMarkdown(
  report: OverdueDistributionReport,
): string {
  const lines = ["# Overdue Revenue Distributions Report", ""];

  lines.push(`**Total Distributions Checked**: ${report.total_checked}`);
  lines.push(`**Overdue Distributions**: ${report.overdue_count}`);
  lines.push("");

  if (report.overdue_distributions.length > 0) {
    lines.push("## Overdue Items", "");

    for (const item of report.overdue_distributions) {
      const deliveredStatus = item.budget_delivered
        ? " [Budget Delivered]"
        : " [Not Delivered]";
      lines.push(
        `### ${item.distribution.deal_name || item.distribution.deal_id}${deliveredStatus}`,
      );
      lines.push(`- **Distribution ID**: ${item.distribution.id}`);
      lines.push(`- **End Date**: ${item.distribution.end_on}`);
      lines.push(`- **Days Overdue**: ${item.days_overdue}`);
      if (item.distribution.project_name) {
        lines.push(`- **Project**: ${item.distribution.project_name}`);
      }
      lines.push(`- **Amount**: ${item.distribution.amount_percent}%`);
      lines.push("");
    }
  } else {
    lines.push("No overdue revenue distributions found.");
  }

  return lines.join("\n");
}

// Billing type and unit ID mappings
const BILLING_TYPE_MAP: Record<number, string> = {
  1: "Fixed",
  2: "Time and Materials",
  3: "Non-Billable",
};

const UNIT_MAP: Record<number, string> = {
  1: "Hour",
  2: "Piece",
  3: "Day",
};

/**
 * Format a service for display
 */
export function formatService(
  service: Service,
  includedData?: unknown[],
): FormattedService {
  const attributes = service.attributes as ServiceAttributes;

  // Extract relationship data
  let dealId: string | null = null;
  let dealName: string | null = null;
  let serviceTypeId: string | null = null;
  let serviceTypeName: string | null = null;
  let personId: string | null = null;
  let personName: string | null = null;

  if (
    service.relationships?.deal?.data &&
    "id" in service.relationships.deal.data
  ) {
    dealId = service.relationships.deal.data.id;

    if (includedData) {
      const deal = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "deals" &&
          "id" in item &&
          (item as { id: unknown }).id === dealId,
      );
      if (deal?.attributes?.name) {
        dealName = deal.attributes.name;
      }
    }
  }

  if (
    service.relationships?.service_type?.data &&
    "id" in service.relationships.service_type.data
  ) {
    serviceTypeId = service.relationships.service_type.data.id;

    if (includedData) {
      const serviceType = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "service_types" &&
          "id" in item &&
          (item as { id: unknown }).id === serviceTypeId,
      );
      if (serviceType?.attributes?.name) {
        serviceTypeName = serviceType.attributes.name;
      }
    }
  }

  if (
    service.relationships?.person?.data &&
    "id" in service.relationships.person.data
  ) {
    personId = service.relationships.person.data.id;

    if (includedData) {
      const person = includedData.find(
        (
          item,
        ): item is {
          type: string;
          id: string;
          attributes?: { first_name?: string; last_name?: string };
        } =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          (item as { type: unknown }).type === "people" &&
          "id" in item &&
          (item as { id: unknown }).id === personId,
      );
      if (person?.attributes) {
        const firstName = person.attributes.first_name || "";
        const lastName = person.attributes.last_name || "";
        personName = `${firstName} ${lastName}`.trim() || null;
      }
    }
  }

  return {
    id: service.id,
    name: attributes.name,
    description: attributes.description || null,
    billing_type:
      BILLING_TYPE_MAP[attributes.billing_type_id] ||
      `Unknown (${attributes.billing_type_id})`,
    unit: UNIT_MAP[attributes.unit_id] || `Unknown (${attributes.unit_id})`,
    price: attributes.price || null,
    quantity: attributes.quantity || null,
    billable: attributes.billable,
    time_tracking_enabled: attributes.time_tracking_enabled,
    expense_tracking_enabled: attributes.expense_tracking_enabled,
    booking_tracking_enabled: attributes.booking_tracking_enabled,
    budget_cap_enabled: attributes.budget_cap_enabled,
    estimated_time: attributes.estimated_time ?? null,
    estimated_time_hours:
      attributes.estimated_time === null || attributes.estimated_time === undefined
        ? null
        : Math.round((attributes.estimated_time / 60) * 100) / 100,
    budgeted_time: attributes.budgeted_time || null,
    worked_time: attributes.worked_time || null,
    revenue: attributes.revenue || null,
    cost: attributes.cost || null,
    profit: attributes.profit || null,
    profit_margin: attributes.profit_margin || null,
    budget_total: attributes.budget_total || null,
    budget_used: attributes.budget_used || null,
    deal_id: dealId,
    deal_name: dealName,
    service_type_id: serviceTypeId,
    service_type_name: serviceTypeName,
    person_id: personId,
    person_name: personName,
  };
}

/**
 * Format services as markdown list
 */
export function formatServiceListMarkdown(
  services: FormattedService[],
  total?: number,
): string {
  if (services.length === 0) {
    return "No services found.";
  }

  const lines = ["# Services", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} services`, "");
  }

  for (const service of services) {
    const billableTag = service.billable ? "" : " [Non-Billable]";
    lines.push(`- **${service.name}** (${service.billing_type})${billableTag}`);
    lines.push(`  ID: ${service.id}`);

    if (service.service_type_name) {
      lines.push(`  Type: ${service.service_type_name}`);
    }

    if (service.deal_name) {
      lines.push(`  Budget: ${service.deal_name}`);
    } else if (service.deal_id) {
      lines.push(`  Budget ID: ${service.deal_id}`);
    }

    if (service.price) {
      const unitLabel = service.unit ? `/${service.unit.toLowerCase()}` : "";
      lines.push(`  Price: ${service.price}${unitLabel}`);
    }

    if (service.estimated_time !== null) {
      lines.push(`  Estimate: ${formatEstimate(service.estimated_time)}`);
    }

    lines.push(`  Quantity: ${service.quantity ?? "—"}`);

    if (service.person_name) {
      lines.push(`  Person: ${service.person_name}`);
    }

    const tracking: string[] = [];
    if (service.time_tracking_enabled) tracking.push("Time");
    if (service.expense_tracking_enabled) tracking.push("Expense");
    if (service.booking_tracking_enabled) tracking.push("Booking");
    if (tracking.length > 0) {
      lines.push(`  Tracking: ${tracking.join(", ")}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Render a service estimate as `103h 7m (6187 min, 103.12 h)`.
 */
function formatEstimate(minutes: number): string {
  const hours = Math.round((minutes / 60) * 100) / 100;
  return `${formatDuration(minutes)} (${minutes} min, ${hours} h)`;
}

/**
 * Format a single service as markdown
 */
export function formatSingleServiceMarkdown(service: FormattedService): string {
  const lines = [`# Service: ${service.name}`, ""];

  lines.push(`**ID**: ${service.id}`);
  lines.push(`**Billing Type**: ${service.billing_type}`);
  lines.push(`**Unit**: ${service.unit}`);
  lines.push(`**Billable**: ${service.billable ? "Yes" : "No"}`);

  if (service.description) {
    lines.push(`**Description**: ${service.description}`);
  }

  if (service.price) {
    lines.push(`**Price**: ${service.price}`);
  }

  if (service.estimated_time !== null) {
    lines.push(`**Estimate**: ${formatEstimate(service.estimated_time)}`);
  }

  if (service.quantity) {
    lines.push(`**Quantity**: ${service.quantity}`);
  }

  if (service.service_type_name) {
    lines.push(
      `**Service Type**: ${service.service_type_name} (ID: ${service.service_type_id})`,
    );
  } else if (service.service_type_id) {
    lines.push(`**Service Type ID**: ${service.service_type_id}`);
  }

  if (service.deal_name) {
    lines.push(`**Budget**: ${service.deal_name} (ID: ${service.deal_id})`);
  } else if (service.deal_id) {
    lines.push(`**Budget ID**: ${service.deal_id}`);
  }

  if (service.person_name) {
    lines.push(`**Person**: ${service.person_name} (ID: ${service.person_id})`);
  } else if (service.person_id) {
    lines.push(`**Person ID**: ${service.person_id}`);
  }

  // Tracking section
  lines.push("");
  lines.push("## Tracking");
  lines.push(
    `- Time: ${service.time_tracking_enabled ? "Enabled" : "Disabled"}`,
  );
  lines.push(
    `- Expense: ${service.expense_tracking_enabled ? "Enabled" : "Disabled"}`,
  );
  lines.push(
    `- Booking: ${service.booking_tracking_enabled ? "Enabled" : "Disabled"}`,
  );
  lines.push(
    `- Budget Cap: ${service.budget_cap_enabled ? "Enabled" : "Disabled"}`,
  );

  // Financial section (if any data available)
  const hasFinancials =
    service.revenue || service.cost || service.profit || service.budget_total;
  if (hasFinancials) {
    lines.push("");
    lines.push("## Financials");

    if (service.revenue) {
      lines.push(`- Revenue: ${service.revenue}`);
    }
    if (service.cost) {
      lines.push(`- Cost: ${service.cost}`);
    }
    if (service.profit) {
      lines.push(`- Profit: ${service.profit}`);
    }
    if (service.profit_margin) {
      lines.push(`- Profit Margin: ${service.profit_margin}%`);
    }
    if (service.budget_total) {
      lines.push(`- Budget Total: ${service.budget_total}`);
    }
    if (service.budget_used) {
      lines.push(`- Budget Used: ${service.budget_used}`);
    }
  }

  // Time section (if any data available)
  const hasTime = service.budgeted_time || service.worked_time;
  if (hasTime) {
    lines.push("");
    lines.push("## Time");

    if (service.budgeted_time) {
      lines.push(`- Budgeted: ${(service.budgeted_time / 60).toFixed(1)}h`);
    }
    if (service.worked_time) {
      lines.push(`- Worked: ${(service.worked_time / 60).toFixed(1)}h`);
    }
  }

  return lines.join("\n");
}

/**
 * Format a service type for display
 */
export function formatServiceType(
  serviceType: ServiceType,
): FormattedServiceType {
  const attributes = serviceType.attributes as ServiceTypeAttributes;

  return {
    id: serviceType.id,
    name: attributes.name,
    description: attributes.description || null,
    archived: attributes.archived_at !== null,
  };
}

/**
 * Format service types as markdown list
 */
export function formatServiceTypeListMarkdown(
  serviceTypes: FormattedServiceType[],
  total?: number,
): string {
  if (serviceTypes.length === 0) {
    return "No service types found.";
  }

  const lines = ["# Service Types", ""];

  if (total !== undefined) {
    lines.push(`**Total**: ${total} service types`, "");
  }

  for (const st of serviceTypes) {
    const status = st.archived ? "(Archived)" : "(Active)";
    lines.push(`- **${st.name}** ${status}`);
    lines.push(`  ID: ${st.id}`);
    if (st.description) {
      lines.push(`  ${st.description}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format a single service type as markdown
 */
export function formatSingleServiceTypeMarkdown(
  serviceType: FormattedServiceType,
): string {
  const lines = [`# Service Type: ${serviceType.name}`, ""];

  lines.push(`**ID**: ${serviceType.id}`);
  lines.push(`**Status**: ${serviceType.archived ? "Archived" : "Active"}`);

  if (serviceType.description) {
    lines.push(`**Description**: ${serviceType.description}`);
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Timer + time-entry formatters
// ---------------------------------------------------------------------------

/**
 * Render minutes as `Hh Mm` (e.g. 95 → "1h 35m"). Returns "0m" for zero.
 */
function formatDuration(minutes: number | null): string {
  if (minutes === null || minutes === undefined) return "—";
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/**
 * Look up a single included resource by type + id.
 */
interface IncludedResource {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, unknown>;
}

function findIncluded(
  included: unknown[] | undefined,
  type: string,
  id: string,
): IncludedResource | null {
  if (!included) return null;
  return (
    (included.find(
      (item): item is IncludedResource =>
        typeof item === "object" &&
        item !== null &&
        "type" in item &&
        (item as { type: unknown }).type === type &&
        "id" in item &&
        (item as { id: unknown }).id === id,
    ) as IncludedResource | undefined) ?? null
  );
}

/**
 * Resolve a related resource ID from a JSON:API relationships block.
 */
function relatedId(
  relationships: Record<string, unknown> | undefined,
  key: string,
): string | null {
  const rel = relationships?.[key] as
    | { data?: { id?: string } | null }
    | undefined;
  return rel?.data?.id ?? null;
}

function personFullName(
  attrs: Record<string, unknown> | undefined,
): string | null {
  if (!attrs) return null;
  const first = (attrs.first_name as string | undefined) ?? "";
  const last = (attrs.last_name as string | undefined) ?? "";
  const name = `${first} ${last}`.trim();
  return name || null;
}

/**
 * Convert a raw JSON:API timer resource into a flattened FormattedTimer.
 *
 * Productive's timer resource only carries `person_id` / `started_at` /
 * `stopped_at` / `total_time`. Service, task, note, and billable_time live
 * on the linked `time_entry`, which must be in `included` (caller should
 * request `?include=time_entry,time_entry.service,time_entry.task,time_entry.project`).
 */
export function formatTimer(
  timer: Timer,
  orgId: string,
  included?: unknown[],
): FormattedTimer {
  const attributes = timer.attributes as TimerAttributes;
  const rels = timer.relationships as Record<string, unknown> | undefined;

  // Resolve the linked time_entry first — that's where all the metadata lives.
  const timeEntryId = relatedId(rels, "time_entry");
  const timeEntry = timeEntryId
    ? findIncluded(included, "time_entries", timeEntryId)
    : null;
  const teRels = (timeEntry?.relationships as Record<string, unknown>) ?? {};
  const teAttrs = (timeEntry?.attributes as Record<string, unknown>) ?? {};

  const serviceId = relatedId(teRels, "service");
  const taskId = relatedId(teRels, "task");
  const personId =
    relatedId(teRels, "person") ??
    (typeof attributes.person_id === "number"
      ? String(attributes.person_id)
      : null);

  const service = serviceId
    ? findIncluded(included, "services", serviceId)
    : null;
  const task = taskId ? findIncluded(included, "tasks", taskId) : null;
  const person = personId ? findIncluded(included, "people", personId) : null;

  // Project comes from the task or the service if either includes it.
  let projectId: string | null = null;
  if (task) {
    projectId = relatedId(
      task as { relationships?: Record<string, unknown> },
      "project",
    );
  }
  if (!projectId && service) {
    projectId = relatedId(
      service as { relationships?: Record<string, unknown> },
      "project",
    );
  }
  const project = projectId
    ? findIncluded(included, "projects", projectId)
    : null;
  const projectName = (project?.attributes?.name as string | undefined) ?? null;

  const stoppedAt = attributes.stopped_at ?? null;
  const startedAt = attributes.started_at;
  const isRunning = stoppedAt === null;

  // Prefer the server's total_time after stop; otherwise derive elapsed from
  // started_at so live UIs get a useful tick.
  let elapsed: number | null = null;
  if (typeof attributes.total_time === "number" && attributes.total_time > 0) {
    elapsed = attributes.total_time;
  } else if (startedAt) {
    const startMs = new Date(startedAt).getTime();
    const endMs = stoppedAt ? new Date(stoppedAt).getTime() : Date.now();
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      elapsed = Math.max(0, Math.round((endMs - startMs) / 60000));
    }
  }

  return {
    id: timer.id,
    started_at: startedAt,
    stopped_at: stoppedAt,
    is_running: isRunning,
    elapsed_minutes: elapsed,
    billable_minutes:
      typeof teAttrs.billable_time === "number"
        ? (teAttrs.billable_time as number)
        : null,
    note: (teAttrs.note as string | null | undefined) ?? null,
    service_id: serviceId,
    service_name: (service?.attributes?.name as string | undefined) ?? null,
    task_id: taskId,
    task_title: (task?.attributes?.title as string | undefined) ?? null,
    task_number:
      typeof task?.attributes?.number === "number"
        ? (task.attributes.number as number)
        : null,
    project_id: projectId,
    project_name: projectName,
    person_id: personId,
    person_name: personFullName(person?.attributes),
    url: timer.id ? `https://app.productive.io/${orgId}/time-tracking` : null,
  };
}

/**
 * Format a timer as a readable Markdown card.
 */
export function formatTimerMarkdown(timer: FormattedTimer): string {
  const status = timer.is_running ? "● Running" : "■ Stopped";
  const lines = [
    `# ${status}`,
    "",
    `**Timer ID**: ${timer.id}`,
    `**Elapsed**: ${formatDuration(timer.elapsed_minutes)}`,
    `**Started**: ${timer.started_at}`,
  ];

  if (timer.stopped_at) {
    lines.push(`**Stopped**: ${timer.stopped_at}`);
  }

  if (timer.service_name) {
    lines.push(`**Service**: ${timer.service_name}`);
  } else if (timer.service_id) {
    lines.push(`**Service ID**: ${timer.service_id}`);
  }

  if (timer.task_title) {
    const num = timer.task_number ? `#${timer.task_number} ` : "";
    lines.push(`**Task**: ${num}${timer.task_title}`);
  } else if (timer.task_id) {
    lines.push(`**Task ID**: ${timer.task_id}`);
  } else if (timer.is_running) {
    lines.push(`**Task**: _(unlinked)_`);
  }

  if (timer.project_name) {
    lines.push(`**Project**: ${timer.project_name}`);
  }

  if (timer.person_name) {
    lines.push(`**Person**: ${timer.person_name}`);
  }

  if (timer.billable_minutes !== null) {
    lines.push(`**Billable**: ${formatDuration(timer.billable_minutes)}`);
  }

  if (timer.note) {
    lines.push("", `**Notes**: ${timer.note}`);
  }

  return lines.join("\n");
}

/**
 * Convert a raw JSON:API time-entry resource into a flattened FormattedTimeEntry.
 */
export function formatTimeEntry(
  entry: TimeEntry,
  included?: unknown[],
): FormattedTimeEntry {
  const attributes = entry.attributes as TimeEntryAttributes;
  const rels = entry.relationships as Record<string, unknown> | undefined;

  const serviceId = relatedId(rels, "service");
  const taskId = relatedId(rels, "task");
  const personId = relatedId(rels, "person");

  const service = serviceId
    ? findIncluded(included, "services", serviceId)
    : null;
  const task = taskId ? findIncluded(included, "tasks", taskId) : null;
  const person = personId ? findIncluded(included, "people", personId) : null;

  let projectId: string | null = null;
  let projectName: string | null = null;
  if (task) {
    projectId = relatedId(
      task as { relationships?: Record<string, unknown> },
      "project",
    );
  }
  if (!projectId && service) {
    projectId = relatedId(
      service as { relationships?: Record<string, unknown> },
      "project",
    );
  }
  if (projectId) {
    const project = findIncluded(included, "projects", projectId);
    projectName = (project?.attributes?.name as string | undefined) ?? null;
  }

  return {
    id: entry.id,
    date: attributes.date,
    time_minutes: attributes.time,
    billable_minutes: attributes.billable_time ?? null,
    note: attributes.note ?? null,
    started_at: attributes.started_at ?? null,
    approved: attributes.approved ?? null,
    service_id: serviceId,
    service_name: (service?.attributes?.name as string | undefined) ?? null,
    task_id: taskId,
    task_title: (task?.attributes?.title as string | undefined) ?? null,
    task_number:
      typeof task?.attributes?.number === "number"
        ? (task.attributes.number as number)
        : null,
    project_id: projectId,
    project_name: projectName,
    person_id: personId,
    person_name: personFullName(person?.attributes),
  };
}

/**
 * Format a single time entry as Markdown.
 */
export function formatTimeEntryMarkdown(entry: FormattedTimeEntry): string {
  const lines = [
    `# Time Entry`,
    "",
    `**ID**: ${entry.id}`,
    `**Date**: ${entry.date}`,
    `**Duration**: ${formatDuration(entry.time_minutes)}`,
  ];

  if (entry.billable_minutes !== null) {
    lines.push(`**Billable**: ${formatDuration(entry.billable_minutes)}`);
  }

  if (entry.service_name) {
    lines.push(`**Service**: ${entry.service_name}`);
  } else if (entry.service_id) {
    lines.push(`**Service ID**: ${entry.service_id}`);
  }

  if (entry.task_title) {
    const num = entry.task_number ? `#${entry.task_number} ` : "";
    lines.push(`**Task**: ${num}${entry.task_title}`);
  } else if (entry.task_id) {
    lines.push(`**Task ID**: ${entry.task_id}`);
  }

  if (entry.project_name) {
    lines.push(`**Project**: ${entry.project_name}`);
  }

  if (entry.person_name) {
    lines.push(`**Person**: ${entry.person_name}`);
  }

  if (entry.started_at) {
    lines.push(`**Started**: ${entry.started_at}`);
  }

  if (entry.approved !== null) {
    lines.push(`**Approved**: ${entry.approved ? "yes" : "no"}`);
  }

  if (entry.note) {
    lines.push("", `**Notes**: ${entry.note}`);
  }

  return lines.join("\n");
}

/**
 * Format a list of time entries as a Markdown table with totals.
 */
export function formatTimeEntryListMarkdown(
  entries: FormattedTimeEntry[],
  total?: number,
): string {
  if (entries.length === 0) {
    return "No time entries found.";
  }

  const totalMinutes = entries.reduce(
    (sum, e) => sum + (e.time_minutes || 0),
    0,
  );
  const totalBillable = entries.reduce(
    (sum, e) => sum + (e.billable_minutes ?? 0),
    0,
  );

  const lines = ["# Time Entries", ""];
  if (total !== undefined) {
    lines.push(`**Total entries**: ${total}`);
  }
  lines.push(`**Total time**: ${formatDuration(totalMinutes)}`);
  lines.push(`**Billable time**: ${formatDuration(totalBillable)}`);
  lines.push("");
  lines.push("| Date | Project | Service | Task | Time | Billable | Note |");
  lines.push("|---|---|---|---|---|---|---|");

  for (const e of entries) {
    const project = e.project_name ?? "—";
    const service = e.service_name ?? "—";
    const taskLabel = e.task_title
      ? `${e.task_number ? `#${e.task_number} ` : ""}${e.task_title}`
      : "—";
    const note = (e.note ?? "").replace(/\|/g, "\\|").replace(/\n+/g, " ");
    const noteShort =
      note.length > 60 ? `${note.slice(0, 57)}...` : note || "—";
    lines.push(
      `| ${e.date} | ${project} | ${service} | ${taskLabel} | ${formatDuration(
        e.time_minutes,
      )} | ${formatDuration(e.billable_minutes)} | ${noteShort} |`,
    );
  }

  return lines.join("\n");
}

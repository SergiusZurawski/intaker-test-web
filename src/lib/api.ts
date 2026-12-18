import { API_BASE_URL } from "@/config";

// --- Auth types ---

interface AuthResponse {
  token: string;
  userId: string;
  email: string;
  role: string;
}

interface ErrorResponse {
  message: string;
  errors?: Record<string, string[]>;
  /** HTTP status of the failed request (e.g. 409 for a concurrent change). */
  status?: number;
}

// --- Core request helper ---

async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const token = localStorage.getItem("auth_token");

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "ngrok-skip-browser-warning": "true",
    ...((options.headers as Record<string, string>) || {}),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    if (response.status === 401) {
      localStorage.removeItem("auth_token");
      localStorage.removeItem("auth_userId");
      localStorage.removeItem("auth_email");
      localStorage.removeItem("auth_role");
      window.location.href = "/login";
      throw { message: "Session expired. Please log in again." };
    }
    const errorData: ErrorResponse = await response.json().catch(() => ({
      message: "An unexpected error occurred",
    }));
    throw { ...errorData, status: response.status } as ErrorResponse;
  }

  // 204 No Content
  if (response.status === 204) {
    return undefined as T;
  }

  return response.json();
}

// --- Auth ---

export async function registerUser(data: {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
}): Promise<AuthResponse> {
  return apiRequest<AuthResponse>("/api/Auth/register", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function loginUser(data: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  return apiRequest<AuthResponse>("/api/Auth/login", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// --- Sprint types ---

export interface SprintListDto {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
  taskCount: number;
  teamId: string | null;
  teamName: string | null;
}

export interface SprintDto {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  teamId: string;
  createdAtUtc: string;
}

export interface BoardTaskDto {
  id: string;
  title: string;
  assigneeId: string | null;
  assigneeName: string | null;
  /** Number of (non-deleted) comments on the task. */
  commentCount: number;
}

export interface SprintBoardDto {
  sprintId: string;
  sprintName: string;
  toDo: BoardTaskDto[];
  inProgress: BoardTaskDto[];
  done: BoardTaskDto[];
}

// --- Sprint endpoints ---

export async function getSprints(): Promise<SprintListDto[]> {
  return apiRequest<SprintListDto[]>("/api/Sprints");
}

export async function createSprint(data: {
  name: string;
  startDate: string;
  endDate: string;
  teamId?: string | null;
}): Promise<SprintDto> {
  return apiRequest<SprintDto>("/api/Sprints", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateSprint(
  id: string,
  data: { name: string; startDate: string; endDate: string }
): Promise<SprintDto> {
  return apiRequest<SprintDto>(`/api/Sprints/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function getSprintBoard(sprintId: string): Promise<SprintBoardDto> {
  return apiRequest<SprintBoardDto>(`/api/Sprints/${sprintId}/board`);
}

// --- Task types ---

export interface TaskDto {
  id: string;
  title: string;
  description: string | null;
  status: string;
  assigneeId: string | null;
  assigneeName: string | null;
  sprintId: string;
  createdByUserId: string;
  createdAtUtc: string;
  updatedAtUtc: string | null;
  /** Number of (non-deleted) comments on the task. */
  commentCount: number;
}

// --- Task endpoints ---

export async function createTask(data: {
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  sprintId: string;
}): Promise<TaskDto> {
  return apiRequest<TaskDto>("/api/Tasks", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getTask(id: string): Promise<TaskDto> {
  return apiRequest<TaskDto>(`/api/Tasks/${id}`);
}

export async function updateTask(
  id: string,
  data: {
    title: string;
    description?: string | null;
    assigneeId?: string | null;
  }
): Promise<TaskDto> {
  return apiRequest<TaskDto>(`/api/Tasks/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteTask(id: string): Promise<void> {
  await apiRequest<void>(`/api/Tasks/${id}`, {
    method: "DELETE",
  });
}

export async function updateTaskStatus(
  taskId: string,
  status: number
): Promise<void> {
  await apiRequest<void>(`/api/Tasks/${taskId}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

// --- Comment types ---

export interface CommentDto {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string;
  /** null for deleted comments (shown as a placeholder). */
  body: string | null;
  createdAtUtc: string;
  editedAtUtc: string | null;
  isDeleted: boolean;
  /** Concurrency token: send it back when editing or deleting. */
  rowVersion: string;
  canEdit: boolean;
  canDelete: boolean;
}

export interface CommentPageDto {
  /** Oldest first. */
  items: CommentDto[];
  /** Pass as `before` to load earlier comments; null when there are none. */
  nextCursor: string | null;
}

// --- Comment endpoints ---

export async function getComments(taskId: string, before?: string | null): Promise<CommentPageDto> {
  const query = before ? `?before=${encodeURIComponent(before)}` : "";
  return apiRequest<CommentPageDto>(`/api/tasks/${taskId}/comments${query}`);
}

/**
 * Adds a comment. Reuse the same idempotencyKey when retrying the same submission:
 * the API then returns the original comment instead of creating a duplicate.
 */
export async function createComment(
  taskId: string,
  body: string,
  idempotencyKey: string
): Promise<CommentDto> {
  return apiRequest<CommentDto>(`/api/tasks/${taskId}/comments`, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ body }),
  });
}

export async function updateComment(
  taskId: string,
  commentId: string,
  body: string,
  rowVersion: string
): Promise<CommentDto> {
  return apiRequest<CommentDto>(`/api/tasks/${taskId}/comments/${commentId}`, {
    method: "PUT",
    body: JSON.stringify({ body, rowVersion }),
  });
}

export async function deleteComment(taskId: string, commentId: string, rowVersion: string): Promise<void> {
  await apiRequest<void>(
    `/api/tasks/${taskId}/comments/${commentId}?rowVersion=${encodeURIComponent(rowVersion)}`,
    { method: "DELETE" }
  );
}

// --- UI settings ---

export interface UiSettingsDto {
  comments: { maxLength: number; pageSize: number };
}

export async function getUiSettings(): Promise<UiSettingsDto> {
  return apiRequest<UiSettingsDto>("/api/settings/ui");
}

// --- Team types ---

export interface TeamDto {
  id: string;
  name: string;
  description: string | null;
  createdAtUtc: string;
}

export interface TeamMemberDto {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
}

// --- Team endpoints ---

export async function getTeams(): Promise<TeamDto[]> {
  return apiRequest<TeamDto[]>("/api/Teams");
}

export async function createTeam(data: {
  name: string;
  description?: string | null;
}): Promise<TeamDto> {
  return apiRequest<TeamDto>("/api/Teams", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getTeamMembers(teamId: string): Promise<TeamMemberDto[]> {
  return apiRequest<TeamMemberDto[]>(`/api/Teams/${teamId}/members`);
}

export async function addTeamMember(
  teamId: string,
  email: string
): Promise<void> {
  await apiRequest<void>(`/api/Teams/${teamId}/members`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

// --- User types ---

export interface UserDto {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  teamId: string | null;
  createdAtUtc: string;
}

// --- User endpoints (Admin only) ---

export async function getUsers(): Promise<UserDto[]> {
  return apiRequest<UserDto[]>("/api/Users");
}

export { apiRequest };
export type { AuthResponse, ErrorResponse };

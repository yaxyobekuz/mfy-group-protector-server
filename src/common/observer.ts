// Region-wide observers never inherit the district executor's write permissions.
export function observerPermissions(user: {role: string; scopeKind: string; viewCategoryId?: string | null; permissions: string[]}) {
  if (user.role !== "viewer" || user.scopeKind !== "province") return user.permissions;
  return ["issues.view", "signals.view", "reports.view", "territory.view",
    ...(user.viewCategoryId ? [] : ["groups.view", "security.view"])];
}

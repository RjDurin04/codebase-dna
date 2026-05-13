export function getUser(id: string): string {
  const userName = `user-${id}`;
  return userName;
}

export function createUser(name: string): string {
  const normalizedName = name.trim();
  return normalizedName;
}

export function updateUser(id: string): string {
  const updatedName = `updated-${id}`;
  return updatedName;
}

export function get_user(id: string): string {
  return id;
}

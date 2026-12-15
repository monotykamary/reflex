export default async function inspect(cua: HostCua) {
  return await cua.status()
}

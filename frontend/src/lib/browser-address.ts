export function browserAddress(input: string) {
  const address = input.trim()
  if (!address || /[\u0000-\u0020\u007f]/.test(address)) throw new Error("请输入有效的网址")
  const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(address)
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(address) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(address)
  const value = !local && hasScheme ? address : `${local ? "http" : "https"}://${address}`
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("请输入有效的网址")
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 16_384) {
    throw new Error("请输入 HTTP 或 HTTPS 网址")
  }
  return url
}

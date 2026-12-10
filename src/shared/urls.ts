/**
 * 远端服务地址（主进程与渲染进程共用）。
 *
 * 地址由构建期变量注入（scripts/build-env.mjs → Vite / esbuild 的 define），
 * 源码里不再写死：fork 用环境变量覆盖，不传时市场默认官方地址、更新默认关闭。
 */
declare const __MARKET_BASE_URL__: string
declare const __UPDATE_BASE_URL__: string

/** 市场/落地页站点地址 */
export const MARKET_BASE_URL = __MARKET_BASE_URL__

/** 更新源前缀；空字符串 = 此构建不检查更新 */
export const UPDATE_BASE_URL = __UPDATE_BASE_URL__

/** 上传角色包页面（角色市场；主进程 shell.openExternal 打开，渲染进程不可传 URL） */
export const UPLOAD_PAGE_URL = `${MARKET_BASE_URL}/market`

/**
 * PetDex 宠物画廊（第三方站点，tomo 与它**只有这一个链接的关系**）。
 *
 * 指向 `/collections` 而不是首页：首页是几千只的瀑布流，`/collections` 是主题合集，
 * 对一个"想给自己的角色配只宠物"的人更好逛。
 *
 * **这是 tomo 唯一提及 petdex.dev 的地方**——我们不在客户端调它的 API、不代下、
 * 不内嵌浏览（决策 33）。用户自己去网站挑，回来跑 CLI，再由本机扫描接住。
 */
export const PETDEX_GALLERY_URL = "https://petdex.dev/collections"

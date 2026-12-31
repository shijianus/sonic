import { defineConfig, loadEnv } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import { wrapperEnv } from './build/getEnv'
import { createProxy } from './build/proxy'
import { createVitePlugins } from './build/plugins'

export default defineConfig(({ mode }) => {
  const root = process.cwd()
  const env = loadEnv(mode, root)
  const viteEnv = wrapperEnv(env)
  const localPages = mode === 'local-pages'

  return {
    plugins: createVitePlugins(viteEnv, localPages),
    server: {
      port: 5089,
      host: '127.0.0.1',
      // 本机 Pages 网关；VITE_PROXY 可覆盖端口或用 [] 关闭代理。
      proxy: createProxy(viteEnv.VITE_PROXY ?? [['/api', 'http://127.0.0.1:8788']]),
    },
    
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    base: localPages ? '/' : viteEnv.VITE_PUBLIC_PATH,
    // 一键启动固定同源，避免旧 .env.local 把 Axios 请求分流到另一个网关。
    define: localPages ? { 'import.meta.env.VITE_APP_BASE_API': JSON.stringify('/api') } : undefined,
    build: {
      // 本地 Pages 只需可运行的同源资源，不生成发布分包或压缩报告。
      ...(localPages ? { minify: false, reportCompressedSize: false } : {}),
      rollupOptions: {
        // 静态资源分类打包
        output: {
          entryFileNames: 'static/js/[name]-[hash].js',
          chunkFileNames: 'static/js/[name]-[hash].js',
          assetFileNames: 'static/[ext]/[name]-[hash].[ext]',
          // 静态资源分拆打包
          manualChunks(id) {
            if (!localPages && id.includes('node_modules')) {
              if (id.toString().indexOf('.pnpm/') !== -1) {
                return id.toString().split('.pnpm/')[1].split('/')[0].toString()
              } else if (id.toString().indexOf('node_modules/') !== -1) {
                return id.toString().split('node_modules/')[1].split('/')[0].toString()
              }
            }
          },
        },
      },
    },
  }
})

import { defineConfig, type UserConfigExport } from '@tarojs/cli';
import TsconfigPathsPlugin from 'tsconfig-paths-webpack-plugin';
import devConfig from './dev';
import prodConfig from './prod';

/**
 * 版权声明头插件：在压缩（terser）**之后**、RealContentHashPlugin（重算 contenthash）
 * **之前**给入口 chunk 追加版权头。
 * 【为什么不用内置 BannerPlugin】它的 processAssets stage 是 ADDITIONAL（早于压缩），
 * 注释会被 terser 连同其他普通注释一起剥掉 —— 2026-10-27 实测产物头部没有它。
 * 中文注释进产物是刻意为之 —— 它是权利声明，不是信息泄露。
 */
class CopyrightBannerPlugin {
  apply(compiler: { webpack: any; hooks: any }): void {
    const webpack = compiler.webpack;
    const BANNER = '/*! 私人晨报助理 · © 2026 · 未经许可不得复制或二次分发 */\n';
    compiler.hooks.compilation.tap('CopyrightBannerPlugin', (compilation: any) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'CopyrightBannerPlugin',
          // OPTIMIZE_HASH(2500) 的前一档：所有压缩/minify 都已完成，而 contenthash 还没定稿
          stage: webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_HASH - 1,
        },
        () => {
          for (const chunk of compilation.chunks) {
            if (!chunk.canBeInitial()) continue; // 只加在入口 chunk（等价 BannerPlugin.entryOnly）
            for (const file of chunk.files) {
              if (!file.endsWith('.js')) continue;
              compilation.updateAsset(file, (source: any) => new webpack.sources.ConcatSource(BANNER, source));
            }
          }
        }
      );
    });
  }
}
// https://taro-docs.jd.com/docs/next/config#defineconfig-辅助函数
export default defineConfig<'webpack5'>(async (merge) => {
  // 产物目录按平台分开：H5 → dist，其它端 → dist-<platform>（如 dist-weapp）。
  // 【为什么必须分开】此前只有 `process.env.TARO_OUTPUT_DIR || 'dist'`，而 `build:weapp`
  // 的 npm script 并没有设这个环境变量 —— 于是**跑一次小程序构建就会把 H5 的 dist 整个覆盖掉**
  // 成小程序产物。危害不止是本地乱：一旦有人在这之后把 dist 发到 gh-pages，
  // **小程序产物就被当成网页发布上线了**。project.config.json 的 miniprogramRoot
  // 与 docs/质量验证报告.md 记的都是 `dist-weapp`，说明"按平台分目录"本就是既定约定，
  // 只是没人把它写进配置 → 在这里一次性收口，不依赖调用方记得传环境变量。
  // 保留 TARO_OUTPUT_DIR 覆盖能力（CI 需要自定义目录时仍可用）。
  // ⚠️ 兜底必须容忍 TARO_ENV 为空：否则会得到 `dist-undefined`。
  const platform = process.env.TARO_ENV || '';
  const outputRoot =
    process.env.TARO_OUTPUT_DIR || (platform && platform !== 'h5' ? `dist-${platform}` : 'dist');

  const baseConfig: UserConfigExport<'webpack5'> = {
    projectName: 'taro_template',
    date: '2025-12-10',
    designWidth: 375,
    deviceRatio: {
      640: 2.34 / 2,
      750: 1,
      375: 2,
      828: 1.81 / 2,
    },
    sourceRoot: 'src',
    outputRoot,
    plugins: ['@tarojs/plugin-html'],
    // 云环境 ID 编译期注入：设系统环境变量 TARO_APP_CLOUD_ENV 后构建，或直接在此填
    // （不用 config.env 字段——Taro 4.1.9 webpack5-runner 对其处理有坑，会破坏 taro-loader entry 分析）
    defineConstants: {
      TARO_APP_CLOUD_ENV: JSON.stringify(process.env.TARO_APP_CLOUD_ENV || ''),
      // 订阅消息模板 id（微信公众平台生成）。空 = 未开通；用完整 `process.env.X` 键，
      // 与 H5_PAY_GATEWAY 同一口径：defineConstants 是字面量替换，裸键替换不到 process.env.*。
      'process.env.TARO_APP_SUBSCRIBE_TEMPLATE_ID': JSON.stringify(process.env.TARO_APP_SUBSCRIBE_TEMPLATE_ID || ''),
      // 降价提醒模板 id（P-01 · 比价）：与晨报模板**分开**，因为微信一次性订阅逐模板授权。
      // 云函数 getBriefing 侧读同名环境变量 PRICE_ALERT_TEMPLATE_ID，两处必须填同一个值。
      'process.env.TARO_APP_PRICE_ALERT_TEMPLATE_ID': JSON.stringify(process.env.TARO_APP_PRICE_ALERT_TEMPLATE_ID || ''),
      // H5 支付网关地址（聚合支付）：留空 = 未开通，页面如实降级到促销码。
      // 键必须写成完整的 `process.env.X`：defineConstants 做的是字面量替换，
      // 裸键 `X` 只能替换裸标识符 `X`，替换不到代码里的 `process.env.X`
      //（2026-11-19 会员页白屏即此：`process is not defined`）。
      // 对照：上面的 TARO_APP_CLOUD_ENV 在 app.tsx 里就是以裸标识符引用的，故用裸键。
      'process.env.H5_PAY_GATEWAY': JSON.stringify(process.env.H5_PAY_GATEWAY || ''),
      // 腾讯云验证码（天御）AppId（2026-12-10）：登录/注册/找回密码**发码前**的人机验证。
      // 留空 = 功能完全关闭（登录页行为与未接线时一致）；填了才生效。
      // ⚠️ 必须写**完整** `process.env.X` 键——理由同上（裸键替换不到 `process.env.X`）。
      // ⚠️ AppId 是**构建期**注入：改完要重新 `npm run build:h5`，旧产物里没有新值。
      // 值本身不进仓库：本仓库是 public，只在构建机设环境变量（见 docs 的填法与验证步骤）。
      'process.env.TARO_APP_CAPTCHA_APPID': JSON.stringify(process.env.TARO_APP_CAPTCHA_APPID || ''),
    },
      copy: {
        patterns: [
          // TabBar PNG（微信 tabBar 仅支持 PNG，F30）+ 品牌 Logo/分享封面：H5 端 config 引用不会被自动打包，需显式拷贝
          { from: 'src/assets/tabbar-png/', to: 'assets/tabbar-png/', ignore: ['*.svg'] },
          { from: 'src/assets/logo.png', to: 'assets/logo.png' },
          { from: 'src/assets/share-cover.jpg', to: 'assets/share-cover.jpg' },
          // 词汇闯关（2026-12-10）：词图与词书正文**不放进 config.copy**。
          //   · H5 端 Taro 不执行 config.copy，统一由 .tools/copy-assets.js 拷（那里已加 job）；
          //   · 小程序端主包有 2 MB 硬上限，24 张 WebP（约 0.8 MB）+ 六本词书（5.8 MB）会把主包顶爆。
          //     ⇒ weapp 本期不打包词图/词书，页面自动跳过图片题、词书库提示"待接分包"。
          //   等接了分包再往这里加。
        ],
        options: {},
      },
    framework: 'react',
    compiler: {
      type: 'webpack5',
      prebundle: {
        enable: false,
      },
    },
    cache: {
      enable: false, // Webpack 持久化缓存配置，建议开启。默认配置请参考：https://docs.taro.zone/docs/config-detail#cache
    },
    mini: {
      postcss: {
        pxtransform: {
          enable: true,
          config: {
            selectorBlackList: ['nut-', 'splash'],
          },
        },
        cssModules: {
          enable: true, // 开启 CSS Modules
          config: {
            namingPattern: 'module', // 仅 *.module.scss 生效
            generateScopedName: '[name]__[local]___[hash:base64:5]',
          },
        },
      },
      webpackChain(chain) {
        chain.resolve.plugin('tsconfig-paths').use(TsconfigPathsPlugin);
      },
    },
    h5: {
      publicPath: './',
      staticDirectory: 'static',
      router: {
        mode: 'hash',
        // 2026-10-29：按页面代码分割。线上静态服务没有 gzip，也没有 Cache-Control/ETag
        // （实测 CloudStudio 网关只回 Content-Length），所以 2.2MB 单包是**每次访问都全额重下**。
        // 拆开后首屏只下「外壳 + 当前页」，其余页面在跳转时按需加载。
        // ⚠️ 代价：部署进行中开着页面的用户，点别的页会拿到已删除的旧 chunk（404）。
        //   兜底在 src/app.tsx 的 chunk 失败监听里：一次自动重载，15s 内只救一次防死循环。
        lazyload: true,
        // ⚠️ 2026-10-12 把 config/ 纳入类型检查后发现的历史缺陷（**只记录，未改行为**）：
        //   这里原本还写着 `animation: false`，附注释解释「关闭页面切换动画，避免把 .taro_page
        //   平移到屏幕外、依赖 onLoad 注入 taro_page_show 类才滑入，弱环境竞态导致整页白屏」。
        //   但 Taro 4.1.9 的 IH5RouterConfig **没有 animation 字段**（只有 mode / customRoutes /
        //   basename / lazyload / renamePagename / forcePath / enhanceAnimation），
        //   且全量 grep 已安装的 @tarojs/* 后确认：**没有任何代码读 router.animation**。
        //   @tarojs/router 的 Page 读的是**应用配置顶层**的 `config.animation`
        //   （node_modules/@tarojs/router/dist/router/page.js `get animation()`），
        //   对应 AppConfig.animation（@tarojs/taro types/taro.config.d.ts：「h5 端路由动画，
        //   默认开启 @since 3.3.18」）。即：这行从写下起就是**死配置**，线上动画一直是开的。
        //   要真正关掉动画，应改 `src/app.config.ts` 顶层加 `animation: false`；
        //   那不在本次允许改动的文件清单内，且属于改变线上可见行为，故此处仅删死配置 + 留档。
      },
      output: {
        filename: 'js/[name].[hash:8].js',
        chunkFilename: 'js/[name].[chunkhash:8].js',
      },
      miniCssExtractPluginOption: {
        ignoreOrder: true,
        filename: 'css/[name].[hash].css',
        chunkFilename: 'css/[name].[chunkhash].css',
      },
      postcss: {
        autoprefixer: {
          enable: true,
          config: {},
        },
        cssModules: {
          enable: true, // 开启 CSS Modules
          config: {
            namingPattern: 'module', // 仅 *.module.scss 生效
            generateScopedName: '[name]__[local]___[hash:base64:5]',
          },
        },
        pxtransform: {
          enable: true,
          config: {
            selectorBlackList: ['body', 'splash'],
            baseFontSize: 37.5,
            unitPrecision: 5,
          },
        },
      },
      webpackChain(chain) {
        chain.resolve.plugin('tsconfig-paths').use(TsconfigPathsPlugin);
        // ⚠️ 2026-10-29 移除 `LimitChunkCountPlugin({ maxChunks: 1 })`。
        //   它当时是为了「旧 html 引用已删除的懒加载 chunk → 白屏」而加的，代价是全站永远一个 2.2MB 包。
        //   但那个白屏的根因是**没有自动恢复**，不是拆包本身：合并成一个包同样会指向旧 hash。
        //   现在两头都治：按页拆包（上面的 lazyload）+ app.tsx 里 chunk 加载失败一次自动重载。
        // 生产构建显式关 sourcemap：映射表会把原始变量名/目录结构还原给浏览器，
        // 是防逆向的基线要求（此前只是"默认没生成"，现在改为配置层确保，防止
        // 将来 Taro 升级或依赖变动后悄悄改回）。开发模式保留 sourcemap 供排障。
        if (process.env.NODE_ENV !== 'development') {
          chain.devtool(false);
        }
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        chain.plugin('copyright-banner').use(CopyrightBannerPlugin);
      },
    },
    rn: {
      appName: 'taroDemo',
      postcss: {
        cssModules: {
          enable: true,
        },
      },
    },
  };
  if (process.env.NODE_ENV === 'development') {
    // 本地开发构建配置（不混淆压缩）
    return merge({}, baseConfig, devConfig);
  }
  // 生产构建配置（默认开启压缩混淆等）
  return merge({}, baseConfig, prodConfig);
});


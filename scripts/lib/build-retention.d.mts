/** 返回应删除的旧打包备份目录名（按时间戳升序保留最新 keep 份）。 */
export declare function stalePreviousBuilds(names: readonly string[], keep?: number): string[]
export declare function cleanObsoleteDesktopArtifacts(directory: string): string[]

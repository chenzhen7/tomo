import type { Db } from "../db"

/** Repository 基类：持有数据库连接 */
export abstract class BaseRepository {
  protected db: Db

  constructor(db: Db) {
    this.db = db
  }
}

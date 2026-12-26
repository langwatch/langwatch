/**
 * Counts the rows of `system.clusters` that name a cluster's own hosts. A Replicated database lists
 * a cluster under its name as well (rows with database_shard_name set), so one of the same name has
 * each host twice. The configured rows win; the database's count where they are the only ones.
 */
export const CLUSTER_HOSTS = `if(countIf(database_shard_name = '') > 0,
    countIf(database_shard_name = ''), count())`;

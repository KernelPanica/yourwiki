export const productTourMigration = `
CREATE TABLE user_product_tours (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 first_visited_at BIGINT NOT NULL,
 outcome TEXT CHECK(outcome IN ('skipped','completed')),
 finished_at BIGINT
);
`;

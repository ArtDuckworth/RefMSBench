TRUNCATE identity.accounts;
INSERT INTO identity.accounts (user_id, email, password_hash, role, status) VALUES
  ('psg_1001', 'passenger@refmsbench.local', 'pbkdf2$100000$qqqqqqqqqqqqqqqqqqqqqg==$FZmDokM/wD9s25Xt2qZxZQm3zhRVtlh/o/AKQpRSDu8=', 'passenger', 'active'),
  ('drv_1001', 'driver@refmsbench.local', 'pbkdf2$100000$u7u7u7u7u7u7u7u7u7u7uw==$D6U74Z6FumHge6DQ7GW80eRB/SqW9jYBuCNU9+e14VQ=', 'driver', 'active'),
  ('adm_local1', 'admin@refmsbench.local', 'pbkdf2$100000$zMzMzMzMzMzMzMzMzMzMzA==$Jo3e2knHDUJG9c6VWpSDrviCV7E/+rsPx0g6K2y4PNo=', 'admin', 'active');

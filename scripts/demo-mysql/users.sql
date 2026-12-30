-- Usuário só-leitura nos dois bancos de demonstração.
DROP USER IF EXISTS 'demo_ro'@'%';
CREATE USER 'demo_ro'@'%' IDENTIFIED BY 'demo_ro';
GRANT SELECT, SHOW VIEW, EXECUTE ON demo_loja.* TO 'demo_ro'@'%';
GRANT SELECT, SHOW VIEW, EXECUTE ON demo_rh.* TO 'demo_ro'@'%';
